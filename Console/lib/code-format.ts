import type { GeneratorOptions } from "../types/contracts";

export const UPPERCASE_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const LOWERCASE_CHARS = "abcdefghijklmnopqrstuvwxyz";
export const NUMBER_CHARS = "0123456789";
export const SYMBOL_CHARS = "!@#$%^&*+-_=?";
export const AMBIGUOUS_CHARS = new Set(["0", "O", "o", "1", "l", "I", "|", "`"]);

export const DEFAULT_GENERATOR_OPTIONS: GeneratorOptions = {
  prefix: "APP",
  suffix: "",
  randomLength: 12,
  uppercase: true,
  lowercase: false,
  numbers: true,
  symbols: false,
  customAlphabet: "",
  separator: "-",
  groupSize: 4,
  caseSensitive: false,
  excludeAmbiguous: true,
};

export function defaultGeneratorOptions(): GeneratorOptions {
  return { ...DEFAULT_GENERATOR_OPTIONS };
}

/** Removes duplicate characters while keeping a stable order. */
function uniqueCharacters(value: string): string {
  const seen = new Set<string>();
  let out = "";
  for (const char of value) {
    if (!seen.has(char)) {
      seen.add(char);
      out += char;
    }
  }
  return out;
}

/** Builds the effective character alphabet from the generator options. */
export function buildAlphabet(options: GeneratorOptions): string {
  let alphabet = "";
  if (options.customAlphabet.trim().length > 0) {
    alphabet = options.customAlphabet.trim();
  } else {
    if (options.uppercase) alphabet += UPPERCASE_CHARS;
    if (options.lowercase) alphabet += LOWERCASE_CHARS;
    if (options.numbers) alphabet += NUMBER_CHARS;
    if (options.symbols) alphabet += SYMBOL_CHARS;
  }
  alphabet = uniqueCharacters(alphabet);
  if (options.excludeAmbiguous) {
    alphabet = Array.from(alphabet)
      .filter((char) => !AMBIGUOUS_CHARS.has(char))
      .join("");
  }
  return alphabet;
}

export function entropyBits(options: GeneratorOptions): number {
  const alphabet = buildAlphabet(options);
  if (alphabet.length < 2 || options.randomLength <= 0) return 0;
  return Math.round(options.randomLength * Math.log2(alphabet.length));
}

export interface GeneratorValidation {
  errors: string[];
  warnings: string[];
  alphabet: string;
  entropyBits: number;
  formattedLength: number;
}

/** Counts separator characters inserted between groups. */
export function separatorCount(randomLength: number, groupSize: number): number {
  if (groupSize <= 0 || randomLength <= groupSize) return 0;
  return Math.ceil(randomLength / groupSize) - 1;
}

/** Total formatted length including prefix, suffix, separators, and random characters. */
export function formattedLength(options: GeneratorOptions): number {
  return (
    options.prefix.length +
    options.suffix.length +
    options.randomLength +
    separatorCount(options.randomLength, options.groupSize) * options.separator.length
  );
}

/** Validates generator configuration and reports security warnings. */
export function validateGeneratorOptions(options: GeneratorOptions): GeneratorValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const alphabet = buildAlphabet(options);
  const bits = entropyBits(options);
  const length = formattedLength(options);

  if (!Number.isInteger(options.randomLength) || options.randomLength < 4) {
    errors.push("Random character count must be an integer of at least 4.");
  }
  if (options.randomLength > 256) {
    errors.push("Random character count must not exceed 256.");
  }
  if (options.groupSize < 0 || !Number.isInteger(options.groupSize)) {
    errors.push("Group size must be a non-negative integer (0 disables grouping).");
  }
  if (options.groupSize > 64) {
    errors.push("Group size must not exceed 64.");
  }
  if (options.separator.length > 1) {
    errors.push("Separator must be empty or a single character.");
  }
  if (options.separator && /\s/.test(options.separator)) {
    errors.push("Separator must not be whitespace.");
  }
  if (/[^\x21-\x7e]/.test(options.prefix) || /[^\x21-\x7e]/.test(options.suffix)) {
    errors.push("Prefix and suffix must use printable ASCII characters without spaces.");
  }
  if (options.prefix.length > 32 || options.suffix.length > 32) {
    errors.push("Prefix and suffix must each be at most 32 characters.");
  }
  if (alphabet.length < 2) {
    errors.push("Select at least one character set or provide a custom alphabet with two or more characters.");
  }
  if (options.lowercase && !options.caseSensitive) {
    errors.push("Lowercase letters require case-sensitive codes.");
  }
  if (options.caseSensitive && !options.lowercase && options.customAlphabet.length === 0) {
    warnings.push("The code is marked case-sensitive but contains no lowercase characters.");
  }
  if (length > 256) {
    errors.push("Total formatted length must not exceed 256 characters.");
  }
  if (alphabet.length >= 2 && bits < 24) {
    errors.push(`Insufficient randomness: the random part provides about ${bits} bits of entropy. Increase the random character count or the alphabet.`);
  } else if (bits < 48) {
    warnings.push(`Low randomness: the random part provides about ${bits} bits of entropy. Consider at least 48 bits.`);
  }
  if (options.customAlphabet && /[^\x21-\x7e]/.test(options.customAlphabet)) {
    errors.push("Custom alphabet must use printable ASCII characters without spaces.");
  }
  if (options.prefix && /[a-z]/.test(options.prefix) && !options.caseSensitive) {
    warnings.push("The prefix contains lowercase letters but codes are case-insensitive; redemption will uppercase it.");
  }
  return { errors, warnings, alphabet, entropyBits: bits, formattedLength: length };
}

/**
 * Formats a raw random part into the complete code.
 * Separators are inserted only between groups of the random part.
 */
export function formatCode(randomPart: string, options: GeneratorOptions): string {
  let grouped = randomPart;
  if (options.groupSize > 0 && options.separator.length > 0 && randomPart.length > options.groupSize) {
    const groups: string[] = [];
    for (let index = 0; index < randomPart.length; index += options.groupSize) {
      groups.push(randomPart.slice(index, index + options.groupSize));
    }
    grouped = groups.join(options.separator);
  }
  return `${options.prefix}${grouped}${options.suffix}`;
}

/**
 * Produces a deterministic format preview. This is NOT a generated secret; the
 * server generates real codes only with a cryptographically secure RNG.
 */
export function previewCode(options: GeneratorOptions): string {
  const alphabet = buildAlphabet(options);
  if (alphabet.length === 0) return `${options.prefix}${options.suffix}`;
  const length = Math.max(1, Math.min(256, options.randomLength || 1));
  let sample = "";
  for (let index = 0; index < length; index += 1) {
    const charIndex = (index * 7 + 3) % alphabet.length;
    sample += alphabet[charIndex];
  }
  return formatCode(sample, options);
}

export function validateCustomCode(code: string, options: { caseSensitive: boolean }): string[] {
  const errors: string[] = [];
  const trimmed = code.trim();
  if (trimmed.length < 10) {
    errors.push("Custom access codes must be at least 10 characters long.");
  }
  if (trimmed.length > 128) {
    errors.push("Custom access codes must be at most 128 characters long.");
  }
  if (/\s/.test(trimmed)) {
    errors.push("Custom access codes must not contain whitespace.");
  }
  if (/[^\x21-\x7e]/.test(trimmed)) {
    errors.push("Custom access codes must use printable ASCII characters only.");
  }
  if (new Set(trimmed).size < 4) {
    errors.push("Custom access codes must use at least four distinct characters.");
  }
  if (!options.caseSensitive && trimmed !== trimmed.toUpperCase()) {
    errors.push("Case-insensitive codes must be uppercase, or enable case sensitivity.");
  }
  return errors;
}
