import { describe, expect, it } from "vitest";
import {
  DEFAULT_GENERATOR_OPTIONS,
  buildAlphabet,
  entropyBits,
  formatCode,
  formattedLength,
  previewCode,
  validateCustomCode,
  validateGeneratorOptions,
} from "../../lib/code-format";
import type { GeneratorOptions } from "../../types/contracts";

function options(overrides: Partial<GeneratorOptions> = {}): GeneratorOptions {
  return { ...DEFAULT_GENERATOR_OPTIONS, ...overrides };
}

describe("code generator validation and preview", () => {
  it("builds alphabets from character sets, custom alphabet and ambiguity exclusion", () => {
    const upper = buildAlphabet(options({ uppercase: true, numbers: false, excludeAmbiguous: false }));
    expect(upper).toBe("ABCDEFGHIJKLMNOPQRSTUVWXYZ");

    const withNumbers = buildAlphabet(options({ uppercase: true, numbers: true, excludeAmbiguous: true }));
    expect(withNumbers).not.toContain("0");
    expect(withNumbers).not.toContain("O");
    expect(withNumbers).not.toContain("1");
    expect(withNumbers).toContain("2");

    const custom = buildAlphabet(options({ customAlphabet: "abcabc", excludeAmbiguous: false }));
    expect(custom).toBe("abc");
  });

  it("computes entropy, formatted length and deterministic previews", () => {
    const opts = options({ prefix: "APP", suffix: "", randomLength: 12, separator: "-", groupSize: 4, excludeAmbiguous: false });
    expect(formattedLength(opts)).toBe(3 + 12 + 2);
    expect(entropyBits(opts)).toBeGreaterThan(60);
    const preview = previewCode(opts);
    expect(preview).toMatch(/^APP[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(previewCode(opts)).toBe(preview);
    expect(formatCode("ABCD1234", options({ groupSize: 4, separator: "-", prefix: "X", suffix: "Y" }))).toBe("XABCD-1234Y");
    expect(formatCode("ABCD1234", options({ groupSize: 0, separator: "-", prefix: "X", suffix: "Y" }))).toBe("XABCD1234Y");
  });

  it("reports errors for weak randomness, invalid lengths and lowercase without case sensitivity", () => {
    const tooShort = validateGeneratorOptions(options({ randomLength: 3 }));
    expect(tooShort.errors.join(" ")).toMatch(/at least 4/i);

    const tooLong = validateGeneratorOptions(options({ randomLength: 300 }));
    expect(tooLong.errors.length).toBeGreaterThan(0);

    const lowEntropy = validateGeneratorOptions(options({ uppercase: true, numbers: false, randomLength: 4, excludeAmbiguous: false }));
    expect(lowEntropy.errors.join(" ")).toMatch(/insufficient randomness/i);

    const lowercase = validateGeneratorOptions(options({ lowercase: true, caseSensitive: false }));
    expect(lowercase.errors.join(" ")).toMatch(/lowercase/i);

    const badSeparator = validateGeneratorOptions(options({ separator: "--" }));
    expect(badSeparator.errors.join(" ")).toMatch(/separator/i);

    const noCharset = validateGeneratorOptions(options({ uppercase: false, lowercase: false, numbers: false, symbols: false, customAlphabet: "" }));
    expect(noCharset.errors.join(" ")).toMatch(/character set|alphabet/i);

    const spacedPrefix = validateGeneratorOptions(options({ prefix: "APP CODE" }));
    expect(spacedPrefix.errors.length).toBeGreaterThan(0);
  });

  it("reports warnings for low-ish entropy and lowercase prefixes in case-insensitive codes", () => {
    const result = validateGeneratorOptions(options({ uppercase: true, numbers: true, randomLength: 8, excludeAmbiguous: false, prefix: "app" }));
    expect(result.errors).toEqual([]);
    expect(result.warnings.join(" ")).toMatch(/low randomness|lowercase/i);
    expect(result.formattedLength).toBe(12);
  });
});

describe("custom access code validation", () => {
  it("accepts strong codes and rejects invalid ones", () => {
    expect(validateCustomCode("WELCOME-2026-BETA", { caseSensitive: false })).toEqual([]);
    expect(validateCustomCode("Case-Sensitive-2026", { caseSensitive: true })).toEqual([]);
    expect(validateCustomCode("short", { caseSensitive: false }).join(" ")).toMatch(/at least 10/i);
    expect(validateCustomCode("HAS SPACE INSIDE", { caseSensitive: false }).join(" ")).toMatch(/whitespace/i);
    expect(validateCustomCode("aaaaaaaaaaaa", { caseSensitive: false }).join(" ")).toMatch(/distinct/i);
    expect(validateCustomCode("lowercase-code-value", { caseSensitive: false }).join(" ")).toMatch(/uppercase/i);
    expect(validateCustomCode("A".repeat(129), { caseSensitive: false }).join(" ")).toMatch(/at most 128/i);
    expect(validateCustomCode("CODE-WITH-ÜNICODE", { caseSensitive: false }).join(" ")).toMatch(/ASCII/i);
  });
});
