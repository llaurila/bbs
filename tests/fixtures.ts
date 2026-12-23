import type { Home, Message, FileInfo, Board } from "../src/core/types.js";

export const home: Home = {
  config: {
    name: "Nightwire BBS",
    description: "A bulletin board for the night shift.",
    sysop: "SysOp",
    welcome: "Welcome to Nightwire.",
    motd: "Share your latest project in General Discussion.",
    timezone: "Europe/Helsinki",
    registration: true,
    maintenance: false,
    maxMessageLength: 10000,
    maxUploadBytes: 10485760,
  },
  user: {
    id: "user1",
    nickname: "Cyberpunk",
    lastLogin: "2026-12-22T19:14:00Z",
  },
};
export const board: Board = {
  id: "general",
  name: "General Discussion",
  description: "Introductions and conversation",
  order: 1,
  total: 1,
  unread: 1,
};
export const message: Message = {
  number: 42,
  date: "2026-12-23T13:42:00Z",
  from: "Cyberpunk",
  to: "All",
  subject: "Greetings from Finland",
  body: "Hello everyone!\n\n  <b>This is plain text</b>",
};
export const file: FileInfo = {
  id: "readme",
  filename: "README.TXT",
  description: "About this BBS",
  size: 2048,
  date: message.date,
  uploader: message.from,
  checksum: "a".repeat(64),
};
