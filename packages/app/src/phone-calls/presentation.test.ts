import { describe, expect, it } from "vitest";
import { clockTimeOptions, numberOptions, parsePhoneNumber } from "./presentation";

describe("parsePhoneNumber", () => {
  it.each([
    ["+1 (555) 010-0123", "+15550100123"],
    ["00 1 555 0100123", "+15550100123"],
    ["+15550100", "+15550100"],
  ])("reads %s", (text, number) => {
    expect(parsePhoneNumber(text)).toBe(number);
  });

  it.each(["", "555 0100", "+0 555 0100", "+1 555", "+1 555 CALL"])("refuses %j", (text) => {
    expect(parsePhoneNumber(text)).toBeNull();
  });
});

it("keeps a saved value that is not one of the choices", () => {
  expect(clockTimeOptions("22:15").map(({ value }) => value)).toContain("22:15");
  expect(clockTimeOptions("22:00")).toHaveLength(48);
  expect(numberOptions([1, 5], 3, String).map(({ value }) => value)).toEqual(["1", "3", "5"]);
});
