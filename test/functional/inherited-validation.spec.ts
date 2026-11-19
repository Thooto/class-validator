import { Contains, MinLength } from '../../src/decorator/decorators';
import { MetadataStorage } from '../../src/metadata/MetadataStorage';
import { ValidationMetadata } from '../../src/metadata/ValidationMetadata';
import { Validator } from '../../src/validation/Validator';
import { ValidationTypes } from '../../src/validation/ValidationTypes';

const validator = new Validator();

describe('inherited validation', () => {
  it('should validate inherited properties', () => {
    expect.assertions(9);

    class MyClass {
      @Contains('hello')
      title: string;
    }

    class MySubClass extends MyClass {
      @MinLength(5)
      name: string;
    }

    const model = new MySubClass();
    model.title = 'helo world';
    model.name = 'my';
    return validator.validate(model).then(errors => {
      expect(errors.length).toEqual(2);
      // subclass own props are validated first
      expect(errors[0].target).toEqual(model);
      expect(errors[0].property).toEqual('name');
      expect(errors[0].constraints).toEqual({ minLength: 'name must be longer than or equal to 5 characters' });
      expect(errors[0].value).toEqual('my');
      // parent props are validated afterwards
      expect(errors[1].target).toEqual(model);
      expect(errors[1].property).toEqual('title');
      expect(errors[1].constraints).toEqual({ contains: 'title must contain a hello string' });
      expect(errors[1].value).toEqual('helo world');
    });
  });
});

describe('inherited validation order', () => {
  it('should validate own properties first, then inherited ones from the root class down', () => {
    class Root {
      @Contains('root')
      rootProp: string;
    }

    class Middle extends Root {
      @Contains('middle')
      middleProp: string;
    }

    class Leaf extends Middle {
      @MinLength(5)
      leafProp: string;
    }

    const model = new Leaf();
    model.rootProp = 'x';
    model.middleProp = 'x';
    model.leafProp = 'x';
    return validator.validate(model).then(errors => {
      expect(errors.map(error => error.property)).toEqual(['leafProp', 'rootProp', 'middleProp']);
    });
  });
});

describe('inherited validation metadata lookup', () => {
  type Registration = { target: Function | string; propertyName: string };

  /** A fresh storage whose rules are named after their registration, plus the registration log. */
  function createStorage(): {
    storage: MetadataStorage;
    registrations: Registration[];
    register: (target: Function | string, propertyName: string) => void;
  } {
    const storage = new MetadataStorage();
    const registrations: Registration[] = [];
    const register = (target: Function | string, propertyName: string): void => {
      storage.addValidationMetadata(
        new ValidationMetadata({ type: ValidationTypes.CUSTOM_VALIDATION, target, propertyName })
      );
      registrations.push({ target, propertyName });
    };
    return { storage, registrations, register };
  }

  function ruleNames(storage: MetadataStorage, targetConstructor: Function): string[] {
    return storage
      .getTargetValidationMetadatas(targetConstructor, undefined, false, false)
      .map(rule => rule.propertyName);
  }

  /**
   * Rules expected by testing `instanceof` against every registered target, in registration order: the target's
   * own rules, then those of the targets it is an instance of.
   */
  function rulesFromScan(registrations: Registration[], targetConstructor: Function): string[] {
    const targets = registrations
      .map(({ target }) => target)
      .filter((target, index, all) => all.indexOf(target) === index);
    const rulesOf = (target: Function | string): string[] =>
      registrations.filter(registration => registration.target === target).map(({ propertyName }) => propertyName);
    const inheritedRules: string[] = [];
    for (const target of targets) {
      if (targetConstructor.prototype instanceof (target as Function) && typeof target !== 'string') {
        if (target !== targetConstructor) inheritedRules.push(...rulesOf(target));
      }
    }
    return [...rulesOf(targetConstructor), ...inheritedRules];
  }

  function outcome(lookUp: () => string[]): string[] | string {
    try {
      return lookUp();
    } catch (error) {
      return `${(error as Error).name}: ${(error as Error).message}`;
    }
  }

  function expectSameAsScan(storage: MetadataStorage, registrations: Registration[], target: Function): void {
    expect(outcome(() => ruleNames(storage, target))).toEqual(outcome(() => rulesFromScan(registrations, target)));
  }

  it('should find the rules of every ancestor, in registration order, and only theirs', () => {
    const { storage, registrations, register } = createStorage();
    class Root {}
    class Middle extends Root {}
    class Leaf extends Middle {}
    class Sibling extends Middle {}
    class Unrelated {}
    register(Root, 'root');
    register(Unrelated, 'unrelated');
    register(Middle, 'middle');
    register(Sibling, 'sibling');
    register(Leaf, 'leaf');

    expect(ruleNames(storage, Leaf)).toEqual(['leaf', 'root', 'middle']);
    [Root, Middle, Leaf, Sibling, Unrelated].forEach(target => expectSameAsScan(storage, registrations, target));
  });

  it('should keep the registration order when a parent is registered after its subclasses', () => {
    const { storage, registrations, register } = createStorage();
    class Parent {}
    class Child extends Parent {}
    class Leaf extends Child {}
    register(Child, 'child');
    register(Parent, 'parent');

    expect(ruleNames(storage, Leaf)).toEqual(['child', 'parent']);
    expectSameAsScan(storage, registrations, Leaf);
  });

  it('should keep the registration order for a subclass declared in a static block of its parent', () => {
    const { storage, registrations, register } = createStorage();
    class Base {
      static Variant: typeof Base;
      static {
        class Variant extends Base {}
        register(Variant, 'variant');
        Base.Variant = Variant;
      }
    }
    register(Base, 'base');
    class Leaf extends Base.Variant {}

    expect(ruleNames(storage, Leaf)).toEqual(['variant', 'base']);
    expectSameAsScan(storage, registrations, Leaf);
  });

  it('should not depend on the `constructor` property of prototypes', () => {
    const { storage, registrations, register } = createStorage();
    class Replaced {}
    class Removed {}
    register(Replaced, 'replaced');
    register(Removed, 'removed');
    Object.defineProperty(Replaced.prototype, 'constructor', { value: function Other(): void {} });
    delete Removed.prototype.constructor;
    class FromReplaced extends Replaced {}
    class FromRemoved extends Removed {}

    expect(ruleNames(storage, FromReplaced)).toEqual(['replaced']);
    expectSameAsScan(storage, registrations, FromReplaced);
    expectSameAsScan(storage, registrations, FromRemoved);
  });

  it('should handle functions whose prototype is shared, replaced, bound away or not an object', () => {
    const { storage, registrations, register } = createStorage();
    function Shared(): void {}
    function SharingPrototype(): void {}
    SharingPrototype.prototype = Shared.prototype;
    function Replaced(): void {}
    const bound = Shared.bind(null);
    register(Shared, 'shared');
    register(SharingPrototype, 'sharingPrototype');
    register(Replaced, 'replaced');
    register(bound, 'bound');
    Replaced.prototype = { hello: 'world' };
    class FromShared extends (Shared as unknown as new () => object) {}
    class FromReplaced extends (Replaced as unknown as new () => object) {}

    expect(ruleNames(storage, FromShared)).toEqual(['shared', 'sharingPrototype', 'bound']);
    expectSameAsScan(storage, registrations, FromShared);
    expectSameAsScan(storage, registrations, FromReplaced);

    function NullPrototype(): void {}
    Object.defineProperty(NullPrototype, 'prototype', { value: null, writable: false });
    register(NullPrototype, 'nullPrototype');
    expect(() => ruleNames(storage, FromShared)).toThrow(TypeError);
    expectSameAsScan(storage, registrations, FromShared);
  });

  it('should honour a prototype that can be redefined after registration', () => {
    const { storage, registrations, register } = createStorage();
    const redefinable = (): void => undefined;
    Object.defineProperty(redefinable, 'prototype', { value: {}, writable: false, configurable: true });
    register(redefinable, 'redefinable');
    const laterPrototype = {};
    Object.defineProperty(redefinable, 'prototype', { value: laterPrototype });
    function FromLater(): void {}
    FromLater.prototype = Object.create(laterPrototype);

    expect(ruleNames(storage, FromLater)).toEqual(['redefinable']);
    expectSameAsScan(storage, registrations, FromLater);
  });

  it('should honour a `Symbol.hasInstance` present at registration, not one added afterwards', () => {
    const { storage, registrations, register } = createStorage();
    const isMarked = (value: unknown): boolean => typeof value === 'object' && value !== null && 'marked' in value;
    class Marked {
      static [Symbol.hasInstance](value: unknown): boolean {
        return isMarked(value);
      }
    }
    class FromMarked extends Marked {}
    class MarkedLater {}
    class Dto {}
    Object.defineProperty(Dto.prototype, 'marked', { value: true });
    class SubDto extends Dto {}
    register(Marked, 'marked');
    register(FromMarked, 'fromMarked');
    register(MarkedLater, 'markedLater');
    register(Dto, 'dto');

    expect(ruleNames(storage, SubDto)).toEqual(['marked', 'fromMarked', 'dto']);
    expectSameAsScan(storage, registrations, SubDto);

    Object.defineProperty(MarkedLater, Symbol.hasInstance, { value: isMarked });
    expect(ruleNames(storage, SubDto)).toEqual(['marked', 'fromMarked', 'dto']);
  });

  it('should handle targets whose prototype is not an object, and an empty registry', () => {
    const { storage, registrations, register } = createStorage();
    expect(storage.getTargetValidationMetadatas(undefined, undefined, false, false)).toEqual([]);
    register(class Registered {}, 'registered');

    expectSameAsScan(storage, registrations, (): void => undefined);
    expect(() => storage.getTargetValidationMetadatas(undefined, undefined, false, false)).toThrow(TypeError);
  });

  it('should fail like an `instanceof` against a schema name once a schema is registered', () => {
    const { storage, registrations, register } = createStorage();
    class Dto {}
    register(Dto, 'dto');
    register('userSchema', 'name');

    expect(() => ruleNames(storage, Dto)).toThrow(TypeError);
    expectSameAsScan(storage, registrations, Dto);
  });

  it('should not inspect the registered classes the target does not inherit from', () => {
    const { storage, register } = createStorage();
    class Parent {}
    class Child extends Parent {}
    register(Parent, 'parent');
    let inspections = 0;
    const countInspections: ProxyHandler<Function> = {
      get: (target, property, receiver) => {
        inspections++;
        return Reflect.get(target, property, receiver);
      },
      getOwnPropertyDescriptor: (target, property) => {
        inspections++;
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
    };
    for (let index = 0; index < 100; index++)
      register(new Proxy(class Unrelated {}, countInspections), `unrelated${index}`);
    inspections = 0;

    expect(ruleNames(storage, Child)).toEqual(['parent']);
    expect(inspections).toBe(0);
  });
});
