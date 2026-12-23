export interface Area {
  id: string;
  name: string;
  description: string;
  order: number;
  archived?: boolean;
}
export interface Config {
  version: 1;
  name: string;
  description: string;
  sysop: string;
  welcome: string;
  motd: string;
  timezone: string;
  registration: boolean;
  maintenance: boolean;
  maxMessageLength: number;
  maxUploadBytes: number;
  allowedExtensions: string[];
  blockedExtensions: string[];
  sessionHours: number;
  messageAreas: Area[];
  fileAreas: Area[];
}
export const THEME_COLOR_KEYS = [
  "background",
  "surface",
  "text",
  "border",
  "primary",
  "hotkey",
  "bar",
  "barText",
  "footerText",
  "bright",
  "success",
  "greeting",
  "action",
  "highlight",
  "muted",
  "input",
  "separator",
  "error",
] as const;
export type ThemeColors = Record<(typeof THEME_COLOR_KEYS)[number], string>;
export interface Theme {
  version: 1;
  colors: ThemeColors;
}
export type PublicConfig = Omit<
  Config,
  | "version"
  | "messageAreas"
  | "fileAreas"
  | "sessionHours"
  | "allowedExtensions"
  | "blockedExtensions"
> & {
  theme: Theme | null;
  bannerRevision: string | null;
};
export interface User {
  id: string;
  nickname: string;
  lastLogin: string | null;
}
export interface Header {
  number: number;
  date: string;
  from: string;
  to: string;
  subject: string;
  replyTo?: number;
}
export interface Message extends Header {
  body: string;
}
export type Draft = Pick<Message, "to" | "subject" | "body" | "replyTo">;
export interface FileInfo {
  id: string;
  filename: string;
  description: string;
  size: number;
  date: string;
  uploader: string;
  checksum: string;
}
export interface Board extends Area {
  unread: number;
  total: number;
}
export interface Home {
  config: PublicConfig;
  user: User | null;
}
