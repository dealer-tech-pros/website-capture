export function xmlText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value && typeof value === "object" && "#text" in value) {
    const inner = (value as { "#text"?: unknown })["#text"];
    return typeof inner === "string" ? inner : "";
  }
  return "";
}