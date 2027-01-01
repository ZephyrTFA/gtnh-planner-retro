"use client";

import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { loginCommunityUser, registerCommunityUser } from "@/lib/community/client";
import type { CommunityUser } from "@/lib/community/types";
import { loadTurnstile, type TurnstileApi } from "@/lib/requests/turnstile";
import { TURNSTILE_SITE_KEY } from "@/lib/site";
import { useT } from "@/lib/i18n";

/** Username/password sign-in for the Worker-backed hosted-plan account. */
export function HostedAuthForm({ onSignedIn }: { onSignedIn: (user: CommunityUser) => void }) {
  const t = useT();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [isBusy, setBusy] = useState(false);
  const [token, setToken] = useState<string>();
  const widgetHost = useRef<HTMLDivElement>(null);
  const widget = useRef<{ api: TurnstileApi; id: string }>(undefined);

  useEffect(() => {
    let cancelled = false;
    setToken(undefined);
    setError(undefined);
    const siteKey = TURNSTILE_SITE_KEY;
    if (!siteKey) {
      setError(t("Turnstile could not load."));
      return;
    }
    loadTurnstile().then(
      (api) => {
        if (cancelled || !widgetHost.current) {
          return;
        }
        const id = api.render(widgetHost.current, {
          sitekey: siteKey,
          action: mode,
          theme: "dark",
          size: "flexible",
          callback: setToken,
          "expired-callback": () => setToken(undefined),
          "timeout-callback": () => setToken(undefined),
          "error-callback": () => setToken(undefined),
        });
        if (id !== undefined) {
          widget.current = { api, id };
        }
      },
      () => {
        if (!cancelled) {
          setError(t("Turnstile could not load."));
        }
      },
    );
    return () => {
      cancelled = true;
      widget.current?.api.remove(widget.current.id);
      widget.current = undefined;
    };
  }, [mode]);

  const submit = async () => {
    if (!token) {
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const user =
        mode === "login"
          ? await loginCommunityUser(username, password, token)
          : await registerCommunityUser(username, password, token);
      onSignedIn(user);
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : t("Sign in failed."));
    } finally {
      setBusy(false);
      setToken(undefined);
      widget.current?.api.reset(widget.current.id);
    }
  };

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex gap-3 text-sm">
        <label className="flex items-center gap-1.5">
          <input
            type="radio"
            name="hosted-auth-mode"
            checked={mode === "login"}
            onChange={() => setMode("login")}
          />
          {t("Sign in")}
        </label>
        <label className="flex items-center gap-1.5">
          <input
            type="radio"
            name="hosted-auth-mode"
            checked={mode === "register"}
            onChange={() => setMode("register")}
          />
          {t("Create account")}
        </label>
      </div>
      <input
        value={username}
        onChange={(event) => setUsername(event.target.value)}
        placeholder={t("Username")}
        autoComplete="username"
        maxLength={24}
        className="w-full rounded border border-line-strong bg-surface-sunken px-2 py-1.5 text-sm"
      />
      <input
        type="password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        placeholder={t("Password")}
        autoComplete={mode === "login" ? "current-password" : "new-password"}
        maxLength={128}
        className="w-full rounded border border-line-strong bg-surface-sunken px-2 py-1.5 text-sm"
      />
      <div ref={widgetHost} className="min-h-8" />
      {error ? <p className="text-sm text-red-500">{error}</p> : null}
      <button
        type="submit"
        disabled={isBusy || username.trim().length < 3 || password.length < 8 || !token}
        className="inline-flex items-center gap-2 rounded border border-cyan-700 bg-cyan-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {isBusy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : null}
        {mode === "login" ? t("Sign in") : t("Create account")}
      </button>
    </form>
  );
}
