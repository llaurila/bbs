import { useEffect, type ReactNode } from "react";

export function useKeys(busy: boolean) {
  useEffect(() => {
    function press(event: KeyboardEvent) {
      const target = event.target;
      if (
        busy ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        !(target instanceof HTMLElement) ||
        target.isContentEditable ||
        target.closest("input,textarea,select")
      )
        return;
      const keys = Array.from(
        document.querySelectorAll<HTMLElement>(
          "main button:not(:disabled),main a[href]",
        ),
      );
      const key = event.key.toLowerCase();
      if (key === "arrowup" || key === "arrowdown") {
        const i = keys.indexOf(target);
        event.preventDefault();
        keys[
          key === "arrowdown"
            ? (i + 1) % keys.length
            : i <= 0
              ? keys.length - 1
              : i - 1
        ]?.focus();
      } else {
        const item = keys.find(
          (node) =>
            node.getAttribute("aria-keyshortcuts")?.toLowerCase() === key,
        );
        if (item) {
          event.preventDefault();
          item.click();
        }
      }
    }
    document.addEventListener("keydown", press);
    return () => document.removeEventListener("keydown", press);
  }, [busy]);
}

export function Key({
  k,
  children,
  action,
  disabled = false,
}: {
  k?: string;
  children: ReactNode;
  action?: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      aria-keyshortcuts={k}
      type={action ? "button" : "submit"}
      onClick={action}
      disabled={disabled}
    >
      {k && <kbd aria-hidden="true">[{k}]</kbd>}
      {children}
    </button>
  );
}

export function Fields({
  children,
  submit,
  back,
  label,
}: {
  children: ReactNode;
  submit: (data: FormData) => Promise<void>;
  back: () => void;
  label: string;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit(new FormData(e.currentTarget));
      }}
    >
      {children}
      <nav>
        <Key>{label}</Key>
        <Key k="Q" action={back}>
          Cancel
        </Key>
      </nav>
    </form>
  );
}

export class Failure extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export async function request<T>(
  path: string,
  body?: object,
  actor?: string,
): Promise<T> {
  const upload = body instanceof File;
  const response = await fetch(
    "/api/" + path,
    body
      ? {
          method: "POST",
          headers: {
            "X-BBS": "1",
            ...(actor ? { "X-BBS-Actor": actor } : {}),
            "Content-Type": upload
              ? "application/octet-stream"
              : "application/json",
          },
          body: upload ? body : JSON.stringify(body),
        }
      : actor
        ? { headers: { "X-BBS-Actor": actor } }
        : {},
  );
  const value = await response.json();
  if (!response.ok)
    throw new Failure(value.error || "Request failed", response.status);
  return value;
}
