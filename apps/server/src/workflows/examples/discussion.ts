// Retain the original CLI example name alongside the built-in chat workflow.
declare const T3: typeof import("../api.ts");
export default { ...T3.discussion, name: "discussion" };
