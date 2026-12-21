import { customAlphabet } from 'nanoid';

const generateId = customAlphabet('0123456789abcdefghijklmnopqrstuvwxyz', 12);

export function uid(prefix = 'id'): string {
  return `${prefix || 'id'}_${generateId()}`;
}
