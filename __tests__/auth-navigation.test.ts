import { describe, expect, it } from "vitest";
import { safeAuthNext } from "@/lib/auth-navigation";
describe("Auth redirects", () => {
  it("allows internal page paths but blocks external, recursive and malformed redirects", () => {
    expect(safeAuthNext("/expenses?month=2026-12")).toBe("/expenses?month=2026-12");
    for (const input of ["//evil.example", "/\\evil.example", "https://evil.example", "/login", "/auth/callback", "/api/token", null]) {
      expect(safeAuthNext(input)).toBe("/dashboard");
    }
  });
});
