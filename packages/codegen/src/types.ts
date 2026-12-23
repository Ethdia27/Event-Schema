import type { UniversalSchema } from '@eventschema/core';
import type { TypePlan } from './plan.js';

export interface GenerateInput {
  schema: UniversalSchema;
  /** Event name, which names the root type: `order.created` becomes `OrderCreated`. */
  event: string;
  namespace?: string;
  version?: number;
}

export interface TargetOptions {
  /** Package or module name, for languages that need one. */
  package?: string;
}

export interface GeneratedFile {
  path: string;
  content: string;
}

export interface GenerationResult {
  files: GeneratedFile[];
  /** Name of the type that represents the payload. */
  rootType: string;
  /** Rules of the schema that the generated types do not enforce. Validate against the schema for those. */
  notes: string[];
}

export interface TargetContext {
  plan: TypePlan;
  /** Lines for the comment at the top of each file. */
  header: string[];
  options: TargetOptions;
  /** Adds a note that applies to this language only. */
  note(text: string): void;
}

/** A language that types can be generated for. Register further ones with `CodeGenerator`. */
export interface CodegenTarget {
  readonly id: string;
  readonly label: string;
  generate(context: TargetContext): GeneratedFile[];
}
