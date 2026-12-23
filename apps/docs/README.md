# Documentation

The pages of the documentation site, built with VitePress. They also read well on GitHub: start with
[Getting started](./guide/getting-started.md).

```bash
pnpm docs:dev
```

- `reference/` is generated from the code by `pnpm docs:generate`. Change the code, not the pages.
- `pnpm docs:check` fails if a reference is out of date, a link leads nowhere, an example in TypeScript has a type
  error, or a command in an example does not exist.
- Examples may need something that the page does not show. Declare it in an HTML comment right above the code block.
