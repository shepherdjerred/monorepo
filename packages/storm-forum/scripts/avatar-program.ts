const opening = "<?php\n\ndeclare(strict_types=1);\n";

/**
 * Puts the payload in front of restore-avatars.php. PHP accepts its
 * `strict_types` declaration only as the first statement of the program.
 */
export function avatarProgram(script: string, payload: string): string {
  if (!script.startsWith(opening)) {
    throw new Error("restore-avatars.php must open with its strict_types line");
  }
  return `${opening}$payload = json_decode(base64_decode('${payload}'), true, 512, JSON_THROW_ON_ERROR);\n${script.slice(opening.length)}`;
}
