import { DEFAULT_RANDOM_NAME, failOpenValidation, pickRandomName } from "./characterCreation";

describe("failOpenValidation / pickRandomName", () => {
  it("fails open to a safe, recognized result", () => {
    expect(failOpenValidation("Ada")).toMatchObject({
      characterName: "Ada",
      isSafe: true,
      recognized: true,
    });
  });

  it("prefers the trimmed name, then a suggestion, then the default", () => {
    expect(pickRandomName({ name: "  Zorro " })).toBe("Zorro");
    expect(pickRandomName({ name: " ", suggestions: ["Robin Hood"] })).toBe("Robin Hood");
    expect(pickRandomName({ suggestions: [""] })).toBe(DEFAULT_RANDOM_NAME);
    expect(pickRandomName(null)).toBe(DEFAULT_RANDOM_NAME);
  });
});
