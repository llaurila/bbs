// JSON encoding escapes C0 controls. Also escape C1 and bidi overrides before
// displaying untrusted names on a terminal, without changing decoded values.
export function printable(value: unknown) {
  return JSON.stringify(value, null, 2).replace(
    /[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

export function print(value: unknown) {
  console.log(printable(value));
}
