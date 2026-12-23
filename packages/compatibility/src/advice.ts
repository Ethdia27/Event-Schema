import type { ChangeCategory, ChangeDraft } from './types.js';

type Breaks = 'backward' | 'forward' | 'both';

/** General advice by category and by the direction that breaks. Dialects can give more specific advice. */
const ADVICE: Partial<Record<ChangeCategory, Partial<Record<Breaks, string>>>> = {
  field_added: {
    backward: 'Make the new field optional or give it a default.',
    forward: 'Upgrade consumers before producers start to send the field.',
    both: 'Make the new field optional, and upgrade consumers before producers.',
  },
  field_removed: {
    backward: 'Upgrade consumers only after old events have been drained or reprocessed.',
    forward: 'Keep sending the field, deprecate it, and remove it once no consumer reads it.',
    both: 'Deprecate the field and keep it until no consumer or stored event needs it.',
  },
  field_renamed: {
    backward:
      'Add the new field next to the old one, send both, and remove the old one after consumers have moved.',
    forward:
      'Add the new field next to the old one, send both, and remove the old one after consumers have moved.',
    both: 'Add the new field next to the old one, send both, and remove the old one after consumers have moved.',
  },
  type_changed: {
    backward: 'Add a new field with the new type and deprecate the old one.',
    forward: 'Upgrade consumers before producers, or add a new field with the new type.',
    both: 'Add a new field with the new type and deprecate the old one.',
  },
  nullability_changed: {
    backward: 'Confirm that no stored event contains null before consumers upgrade.',
    forward: 'Upgrade consumers to handle null before producers send it.',
  },
  requirement_changed: {
    backward: 'Confirm that every producer already sends the field, and that no retained event lacks it.',
    forward: 'Upgrade consumers to handle a missing field before producers stop sending it.',
  },
  enum_value_added: { forward: 'Upgrade consumers before producers send the new value.' },
  enum_value_removed: {
    backward: 'Keep the value and mark it as deprecated until no retained event uses it.',
  },
  constraint_changed: {
    backward: 'Check that existing events satisfy the tighter constraint before consumers upgrade.',
    forward: 'Upgrade consumers before producers send values outside the old limits.',
    both: 'Publish the change as a new event type, or validate the overlap by hand.',
  },
  variant_added: { forward: 'Upgrade consumers to handle the new variant before producers send it.' },
  variant_removed: { backward: 'Keep the variant until no retained event uses it.' },
  content_model_changed: {
    backward: 'Check that no existing event contains undeclared fields.',
    forward: 'Upgrade consumers before producers send undeclared fields.',
  },
  format_changed: {
    both: 'Publish the event under a new name. A schema cannot move between formats compatibly.',
  },
};

export function adviseGenerally(change: ChangeDraft): string {
  const [backward, forward] = [change.backward.verdict, change.forward.verdict];
  const fails = (verdict: string) => verdict === 'incompatible' || verdict === 'unknown';
  if (backward === 'unknown' || forward === 'unknown') {
    if (backward !== 'incompatible' && forward !== 'incompatible') {
      return 'Review this rule by hand, ideally by validating recorded events against the new version.';
    }
  }
  const breaks: Breaks | null =
    fails(backward) && fails(forward)
      ? 'both'
      : fails(backward)
        ? 'backward'
        : fails(forward)
          ? 'forward'
          : null;
  if (breaks) {
    const specific = ADVICE[change.category]?.[breaks];
    if (specific) return specific;
    return breaks === 'forward'
      ? 'Upgrade consumers before producers adopt the new version.'
      : 'Avoid this change, or publish it under a new event name.';
  }
  if (backward === 'warning' || forward === 'warning')
    return 'Confirm with the affected consumers that the difference is acceptable.';
  return 'No action is needed.';
}
