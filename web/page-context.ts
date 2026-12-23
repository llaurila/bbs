import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import type {
  Area,
  Board,
  FileInfo,
  Header,
  Home,
  Message,
} from "../src/core/types.js";

export type Overview = { headers: Header[]; firstUnread: number | null };
export type Index = { area: Area; scan: boolean };
export type BoardPage = Index & Overview & { message?: Message };
export type Directory = { area: Area; files: FileInfo[] };
export type SystemScreen =
  | {
      title:
        | "Welcome"
        | "Goodbye"
        | "Register"
        | "User settings"
        | "Change password"
        | "About"
        | "Maintenance";
    }
  | { title: "Sign in"; nickname?: string; notice?: string }
  | { title: "Main menu"; boards?: Board[] };
export type AreaScreen =
  | { title: "Message boards" | "New messages"; boards: Board[] }
  | { title: "File areas"; areas: Area[] };
export type MessageScreen = {
  title: "Message list" | "Reader" | "Go to message" | "New message" | "Reply";
  board: BoardPage;
};
export type FileScreen =
  | { title: "Files" | "Upload file"; directory: Directory }
  | { title: "File details"; directory: Directory; file: FileInfo };
export type Screen = SystemScreen | AreaScreen | MessageScreen | FileScreen;

// Browser-only rendering dependencies. Navigation and requests remain owned by App.
export type PageContext = {
  config: Home["config"];
  user: Home["user"] | undefined;
  title: Screen["title"];
  go: Dispatch<SetStateAction<Screen>>;
  setHome: Dispatch<SetStateAction<Home | undefined>>;
  channel: RefObject<BroadcastChannel | null>;
  api: <T>(path: string, body?: object, actor?: string) => Promise<T>;
  run: (task: () => Promise<void>) => Promise<void>;
  connect: () => Promise<void>;
  boards: (scan?: boolean) => Promise<void>;
  areas: () => Promise<void>;
  files: (area: Area) => Promise<void>;
  open: (index: Index, mode: "list" | "unread" | number) => Promise<void>;
  date: (value: string) => string;
  quit: ReactNode;
  welcome: () => void;
  about: ReactNode;
  previous: string;
};

export const num = (n: number) => String(n).padStart(4, "0");
export const path = (area: Area) => `boards/${area.id}`;
export const filesPath = (area: Area) => `files/${area.id}`;
export const digit = (index: number) =>
  index < 9 ? String(index + 1) : undefined;
export const text = (data: FormData, key: string) => String(data.get(key));
