import { z } from "zod";

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 24;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
export const TURNSTILE_TOKEN_MAX = 2048;

const username = z
  .string()
  .trim()
  .min(USERNAME_MIN)
  .max(USERNAME_MAX)
  .regex(/^[A-Za-z0-9_.-]+$/);
const password = z.string().min(PASSWORD_MIN).max(PASSWORD_MAX);
const turnstileToken = z.string().min(1).max(TURNSTILE_TOKEN_MAX);

export const authSchema = z
  .object({
    username,
    password,
    turnstileToken,
  })
  .strict();

export type AuthCredentials = z.infer<typeof authSchema>;
