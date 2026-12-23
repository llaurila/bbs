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
export interface ThemeColors {
  background: string;
  surface: string;
  text: string;
  border: string;
  primary: string;
  hotkey: string;
  bar: string;
  barText: string;
  footerText: string;
  bright: string;
  success: string;
  greeting: string;
  action: string;
  highlight: string;
  muted: string;
  input: string;
  separator: string;
  error: string;
}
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
