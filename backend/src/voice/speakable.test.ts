import { describe, expect, it } from "vitest";
import { speakable, speakText } from "./speakable.js";

describe("speakable", () => {
  it("turns amounts into words the voice can say", () => {
    expect(speakText("₦1,000")).toBe("1000 naira");
    expect(speakText("spent ₦3,999.62, net -₦31,229.2")).toBe("spent 3999 naira 62 kobo, net minus 31229 naira 20 kobo");
    expect(speakText("$2.96 today")).toBe("2 dollars 96 cents today");
    expect(speakText("2,041 kcal")).toBe("2041 kcal");
    expect(speakable({ spent: "₦8,750", items: [{ total: "₦1,500" }], n: 3 })).toEqual({ spent: "8750 naira", items: [{ total: "1500 naira" }], n: 3 });
  });
});
