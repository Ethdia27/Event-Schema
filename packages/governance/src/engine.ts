import { EventSchemaError, matchesName, type RegExpFactory } from '@eventschema/core';
import { BUILT_IN_POLICIES } from './policies.js';
import type {
  GovernanceResult,
  GovernanceSubject,
  PolicyDefinition,
  PolicyType,
  PolicyViolation,
} from './types.js';

export interface GovernanceOptions {
  /** Pattern engine for policies written by users. */
  regExp?: RegExpFactory;
  now?: () => Date;
}

/** Evaluates policies. Knows nothing about where they are stored or who may change them. */
export class GovernanceEngine {
  readonly #types = new Map<string, PolicyType>();
  readonly #regExp: RegExpFactory;
  readonly #now: () => Date;

  constructor(options: GovernanceOptions = {}) {
    this.#regExp = options.regExp ?? ((pattern) => new RegExp(pattern, 'u'));
    this.#now = options.now ?? (() => new Date());
    for (const type of BUILT_IN_POLICIES) this.registerPolicyType(type as PolicyType);
  }

  /** Adds an organisation-specific kind of policy implemented in code. */
  registerPolicyType<C>(type: PolicyType<C>): this {
    if (this.#types.has(type.id)) {
      throw new EventSchemaError('CONFLICT', `A policy type named "${type.id}" is already registered`);
    }
    this.#types.set(type.id, type as PolicyType);
    return this;
  }

  listPolicyTypes(): Array<Pick<PolicyType, 'id' | 'title' | 'description' | 'stages' | 'example'>> {
    return [...this.#types.values()].map(({ id, title, description, stages, example }) => ({
      id,
      title,
      description,
      stages,
      example,
    }));
  }

  /** Throws `INVALID_INPUT` when the type is unknown or the configuration does not fit it. */
  assertValid(policy: Pick<PolicyDefinition, 'type' | 'config'>): void {
    this.#type(policy.type).parseConfig(policy.config, { regExp: this.#regExp });
  }

  evaluate(policies: readonly PolicyDefinition[], subject: GovernanceSubject): GovernanceResult {
    const violations: PolicyViolation[] = [];
    const evaluated: string[] = [];
    const context = { now: this.#now(), regExp: this.#regExp };
    for (const policy of policies) {
      const { enforcement } = policy;
      if (enforcement === 'off' || !matchesName(policy.namespaces, subject.schema.namespace)) continue;
      const type = this.#type(policy.type);
      if (!type.stages.includes(subject.stage)) continue;
      evaluated.push(policy.name);
      for (const finding of type.evaluate(type.parseConfig(policy.config, context), subject, context)) {
        violations.push({
          ...finding,
          policyId: policy.id,
          policyName: policy.name,
          policyType: policy.type,
          enforcement,
          explanation: policy.description || type.description,
        });
      }
    }
    return {
      stage: subject.stage,
      allowed: !violations.some((v) => v.enforcement === 'block'),
      requiresApproval: violations.some((v) => v.enforcement === 'require_approval'),
      violations,
      evaluated,
    };
  }

  #type(id: string): PolicyType {
    const type = this.#types.get(id);
    if (!type) {
      throw new EventSchemaError('INVALID_INPUT', `Unknown policy type "${id}"`, {
        hint: `Available types: ${[...this.#types.keys()].join(', ')}.`,
      });
    }
    return type;
  }
}
