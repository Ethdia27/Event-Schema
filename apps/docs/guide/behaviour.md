# Compatible does not mean safe

A compatibility check compares the **structure** of data. It answers one question: can the reader decode and
accept what the writer sends? It does not know what your code does with the values.

All of these pass every compatibility check:

| Change                                                         | What goes wrong                                 |
| -------------------------------------------------------------- | ----------------------------------------------- |
| `amount` was in euros and is now in cents                      | Customers are charged a hundredfold             |
| `order.created` is now sent before payment instead of after it | Goods are shipped that nobody paid for          |
| `status` keeps its type `string` but gets a new value          | A `switch` without a default ignores the order  |
| An optional field that was always filled is now left out       | A consumer that relied on it fails              |
| Events arrive twice, or in another order                       | A consumer that is not idempotent counts double |
| `customer_id` now refers to another system                     | Lookups find nobody, or the wrong person        |

It also works the other way round: an "incompatible" change may do no harm, because the only consumer never
looks at that field.

## What EventSchema does about it

- Every report carries a note that it covers structure only. No screen, command or API response calls a change
  "safe". The best result of an impact analysis is `no_structural_impact_found`.
- Impact reports list only services that are **known**: declared by somebody, or seen in telemetry. The report
  says which, and warns that others may exist.
- Migration plans contain a step to confirm the behaviour with the owners of the consumers.

## What you should do about it

- Write down what a field means: its unit, when it is present, and when the event is sent. A policy can
  [require descriptions](../reference/policies.md#field_documentation).
- Prefer `enum` over free text, so that new values become visible as a change.
- Test consumers with recorded events, not only with examples.
- Give a field with a new meaning a new name.
- State rules that schemas cannot express as [payload rules](./validation.md#your-own-rules), for example that
  the total is the sum of the lines.
