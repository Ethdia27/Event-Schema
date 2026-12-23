/** The API client alone, without local validation, for use in browsers. */
export { EventSchemaError } from '@eventschema/core';
export { HttpClient, type HttpOptions } from './http.js';
export {
  Events,
  type GeneratedFiles,
  Organisations,
  type PageOptions,
  paginate,
  Schemas,
  Services,
} from './resources.js';
