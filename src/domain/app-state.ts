// [役割] 画面の状態の型（表示中のタブ・API接続状態など）
export type AppView = "dashboard" | "analysis" | "practice" | "lyrics";

export type ApiStatus = "offline" | "connected" | "auth-required";
