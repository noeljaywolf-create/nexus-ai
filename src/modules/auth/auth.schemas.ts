import { z } from "zod";

export const registerSchema = z.object({
  organizationName: z.string().min(2).max(200),
  fullName: z.string().min(2).max(200),
  email: z.email().max(320),
  password: z
    .string()
    .min(10, "Password must be at least 10 characters")
    .max(200),
});

export const loginSchema = z.object({
  email: z.email().max(320),
  password: z.string().min(1).max(200),
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(10).max(500),
});

export const logoutSchema = z.object({
  refreshToken: z.string().min(10).max(500),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z
    .string()
    .min(10, "Password must be at least 10 characters")
    .max(200),
});

export const forgotPasswordSchema = z.object({
  email: z.email().max(320),
});

export const resetPasswordSchema = z.object({
  resetToken: z.string().min(10).max(500),
  newPassword: z
    .string()
    .min(10, "Password must be at least 10 characters")
    .max(200),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshInput = z.infer<typeof refreshSchema>;
export type LogoutInput = z.infer<typeof logoutSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
