import { ValidationMetadata } from './ValidationMetadata';
import { ConstraintMetadata } from './ConstraintMetadata';
import { ValidationSchema } from '../validation-schema/ValidationSchema';
import { ValidationSchemaToMetadataTransformer } from '../validation-schema/ValidationSchemaToMetadataTransformer';
import { getGlobal } from '../utils';

/**
 * A registered validation target (class or schema name) with its registration rank and rules.
 */
interface RegisteredTarget {
  target: any;
  rank: number;
  metadatas: ValidationMetadata[];
}

/**
 * Storage all metadatas.
 */
export class MetadataStorage {
  // -------------------------------------------------------------------------
  // Private properties
  // -------------------------------------------------------------------------

  /** Written only by `addValidationMetadata`, which keeps the two target indexes below in sync. */
  private validationMetadatas: Map<any, ValidationMetadata[]> = new Map();
  private constraintMetadatas: Map<any, ConstraintMetadata[]> = new Map();
  /** Indexable targets by prototype: the ancestors of a class lie along its prototype chain. */
  private indexedTargetsByPrototype: Map<object, RegisteredTarget[]> = new Map();
  /** The other targets (schema names, other functions), tested with `instanceof`. */
  private otherTargets: RegisteredTarget[] = [];

  get hasValidationMetaData(): boolean {
    return !!this.validationMetadatas.size;
  }

  // -------------------------------------------------------------------------
  // Public Methods
  // -------------------------------------------------------------------------

  /**
   * Adds a new validation metadata.
   */
  addValidationSchema(schema: ValidationSchema): void {
    const validationMetadatas = new ValidationSchemaToMetadataTransformer().transform(schema);
    validationMetadatas.forEach(validationMetadata => this.addValidationMetadata(validationMetadata));
  }

  /**
   * Adds a new validation metadata.
   */
  addValidationMetadata(metadata: ValidationMetadata): void {
    const existingMetadata = this.validationMetadatas.get(metadata.target);

    if (existingMetadata) {
      existingMetadata.push(metadata);
    } else {
      const metadatas = [metadata];
      this.validationMetadatas.set(metadata.target, metadatas);
      this.registerTarget({ target: metadata.target, rank: this.validationMetadatas.size, metadatas });
    }
  }

  /**
   * Adds a new constraint metadata.
   */
  addConstraintMetadata(metadata: ConstraintMetadata): void {
    const existingMetadata = this.constraintMetadatas.get(metadata.target);

    if (existingMetadata) {
      existingMetadata.push(metadata);
    } else {
      this.constraintMetadatas.set(metadata.target, [metadata]);
    }
  }

  /**
   * Groups metadata by their property names.
   */
  groupByPropertyName(metadata: ValidationMetadata[]): { [propertyName: string]: ValidationMetadata[] } {
    const grouped: { [propertyName: string]: ValidationMetadata[] } = {};
    metadata.forEach(metadata => {
      if (!grouped[metadata.propertyName]) grouped[metadata.propertyName] = [];
      grouped[metadata.propertyName].push(metadata);
    });
    return grouped;
  }

  /**
   * Gets all validation metadatas for the given object with the given groups.
   */
  getTargetValidationMetadatas(
    targetConstructor: Function,
    targetSchema: string,
    always: boolean,
    strictGroups: boolean,
    groups?: string[]
  ): ValidationMetadata[] {
    const includeMetadataBecauseOfAlwaysOption = (metadata: ValidationMetadata): boolean => {
      // `metadata.always` overrides global default.
      if (typeof metadata.always !== 'undefined') return metadata.always;

      // `metadata.groups` overrides global default.
      if (metadata.groups && metadata.groups.length) return false;

      // Use global default.
      return always;
    };

    const excludeMetadataBecauseOfStrictGroupsOption = (metadata: ValidationMetadata): boolean => {
      if (strictGroups) {
        // Validation is not using groups.
        if (!groups || !groups.length) {
          // `metadata.groups` has at least one group.
          if (metadata.groups && metadata.groups.length) return true;
        }
      }

      return false;
    };

    // get directly related to a target metadatas
    const filteredForOriginalMetadatasSearch = this.validationMetadatas.get(targetConstructor) || [];
    const originalMetadatas = filteredForOriginalMetadatasSearch.filter(metadata => {
      if (metadata.target !== targetConstructor && metadata.target !== targetSchema) return false;
      if (includeMetadataBecauseOfAlwaysOption(metadata)) return true;
      if (excludeMetadataBecauseOfStrictGroupsOption(metadata)) return false;
      if (groups && groups.length > 0)
        return metadata.groups && !!metadata.groups.find(group => groups.indexOf(group) !== -1);

      return true;
    });

    // get metadatas for inherited classes
    const filteredForInheritedMetadatasSearch: ValidationMetadata[] = [];
    for (const inheritedTarget of this.getInheritedTargets(targetConstructor)) {
      filteredForInheritedMetadatasSearch.push(...inheritedTarget.metadatas);
    }
    const inheritedMetadatas = filteredForInheritedMetadatasSearch.filter(metadata => {
      // if target is a string it's means we validate against a schema, and there is no inheritance support for schemas
      if (typeof metadata.target === 'string') return false;
      if (metadata.target === targetConstructor) return false;
      if (metadata.target instanceof Function && !(targetConstructor.prototype instanceof metadata.target))
        return false;
      if (includeMetadataBecauseOfAlwaysOption(metadata)) return true;
      if (excludeMetadataBecauseOfStrictGroupsOption(metadata)) return false;
      if (groups && groups.length > 0)
        return metadata.groups && !!metadata.groups.find(group => groups.indexOf(group) !== -1);

      return true;
    });

    // filter out duplicate metadatas, prefer original metadatas instead of inherited metadatas
    const uniqueInheritedMetadatas = inheritedMetadatas.filter(inheritedMetadata => {
      return !originalMetadatas.find(originalMetadata => {
        return (
          originalMetadata.propertyName === inheritedMetadata.propertyName &&
          originalMetadata.type === inheritedMetadata.type
        );
      });
    });

    return originalMetadatas.concat(uniqueInheritedMetadatas);
  }

  /**
   * Gets all validator constraints for the given object.
   */
  getTargetValidatorConstraints(target: Function): ConstraintMetadata[] {
    return this.constraintMetadatas.get(target) || [];
  }

  // -------------------------------------------------------------------------
  // Private Methods
  // -------------------------------------------------------------------------

  /**
   * Indexes a target by its prototype when that prototype can never be replaced and `instanceof` has its
   * default behaviour, as for ordinary classes: `instanceof` against it then amounts to finding it on a
   * prototype chain. Decided once, at registration: a `Symbol.hasInstance` given to the target or its
   * parents afterwards is not honoured.
   */
  private registerTarget(registeredTarget: RegisteredTarget): void {
    const { target } = registeredTarget;
    const prototypeDescriptor =
      typeof target === 'function' ? Object.getOwnPropertyDescriptor(target, 'prototype') : undefined;
    const isIndexable =
      prototypeDescriptor !== undefined &&
      !prototypeDescriptor.writable &&
      !prototypeDescriptor.configurable &&
      Object(prototypeDescriptor.value) === prototypeDescriptor.value &&
      target[Symbol.hasInstance] === Function.prototype[Symbol.hasInstance];
    if (!isIndexable) {
      this.otherTargets.push(registeredTarget);
      return;
    }

    const targetsSharingPrototype = this.indexedTargetsByPrototype.get(prototypeDescriptor.value);
    if (targetsSharingPrototype) targetsSharingPrototype.push(registeredTarget);
    else this.indexedTargetsByPrototype.set(prototypeDescriptor.value, [registeredTarget]);
  }

  /**
   * Registered targets for which `targetConstructor.prototype instanceof target` holds, in registration order:
   * indexed targets are found along the prototype chain, the other targets are tested one by one.
   */
  private getInheritedTargets(targetConstructor: Function): RegisteredTarget[] {
    // with nothing registered there is nothing to inherit (`targetConstructor` may even be undefined)
    if (!this.validationMetadatas.size) return [];

    const targetPrototype = targetConstructor.prototype;
    const inheritedTargets = this.otherTargets.filter(({ target }) => targetPrototype instanceof target);
    // a primitive is an instance of nothing
    if (Object(targetPrototype) === targetPrototype) {
      let prototype = Object.getPrototypeOf(targetPrototype);
      while (prototype !== null) {
        const indexedTargets = this.indexedTargetsByPrototype.get(prototype);
        if (indexedTargets) inheritedTargets.push(...indexedTargets);
        prototype = Object.getPrototypeOf(prototype);
      }
    }
    return inheritedTargets.sort((a, b) => a.rank - b.rank);
  }
}

/**
 * Gets metadata storage.
 * Metadata storage follows the best practices and stores metadata in a global variable.
 */
export function getMetadataStorage(): MetadataStorage {
  const global = getGlobal();

  if (!global.classValidatorMetadataStorage) {
    global.classValidatorMetadataStorage = new MetadataStorage();
  }

  return global.classValidatorMetadataStorage;
}
