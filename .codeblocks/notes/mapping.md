# Mapping

- Two steps: `scan.ts` reads the project, `mapping.ts` groups it. The scan never calls the model; grouping calls it once.
- Every source file must end in exactly one block. `assemble` guarantees that even when the model's answer misses files.
