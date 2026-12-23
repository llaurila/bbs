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
    theme: {
      version: 1,
      colors: {
        background: "#040615",
        surface: "#080b22",
        text: "#cbc8ff",
        border: "#6660cb",
        primary: "#6dfaff",
        hotkey: "#ffda72",
        bar: "#272163",
        barText: "#dfddff",
        footerText: "#c3c1ff",
        bright: "#ffffff",
        success: "#6bffce",
        greeting: "#f3efff",
        action: "#f2eeff",
        highlight: "#39348b",
        muted: "#9892b7",
        input: "#101437",
        separator: "#443e8b",
        error: "#ffabae",
      },
    },
    bannerRevision: null,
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
