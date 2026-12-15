import { describe, expect, it } from "vitest";
import { DEFAULT_FONT_SIZE, FONT_SIZES, stepFontSize } from "./canvas";

describe("stepFontSize", () => {
    it("starts from the default size when a node has none", () => {
        expect(stepFontSize(undefined, 1)).toBe(14);
        expect(stepFontSize(undefined, -1)).toBe(10);
        expect(DEFAULT_FONT_SIZE).toBe(12);
    });

    it("moves one step through the scale", () => {
        expect(stepFontSize(16, 1)).toBe(18);
        expect(stepFontSize(16, -1)).toBe(14);
    });

    it("stops at either end", () => {
        expect(stepFontSize(FONT_SIZES[0], -1)).toBe(FONT_SIZES[0]);
        expect(stepFontSize(FONT_SIZES[FONT_SIZES.length - 1], 1)).toBe(FONT_SIZES[FONT_SIZES.length - 1]);
    });

    it("snaps a size that is not on the scale to its neighbour", () => {
        expect(stepFontSize(15, 1)).toBe(16);
        expect(stepFontSize(15, -1)).toBe(14);
    });
});
