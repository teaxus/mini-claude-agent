// Minimal ambient declarations so @mca/core stays platform-independent.
//
// core's tsconfig sets `lib: ["ESNext"]` (no DOM, no @types/node) to enforce
// zero platform dependencies at the type level. `AbortSignal` is a standard JS
// runtime global available across Node/Bun/browsers/RN, but it is not part of
// the ESNext lib, so we declare the tiny surface we reference here. We do NOT
// pull in `lib.dom` to avoid leaking the entire DOM API surface into core.

interface AbortSignal {
  readonly aborted: boolean;
}
