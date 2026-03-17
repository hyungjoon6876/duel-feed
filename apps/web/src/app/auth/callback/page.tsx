'use client';

import { useEffect, useState } from 'react';

type CallbackState = 'loading' | 'success' | 'error';

export default function AuthCallbackPage() {
  const [state, setState] = useState<CallbackState>('loading');
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const error = params.get('error');

    if (error) {
      setErrorMessage(decodeURIComponent(error));
      setState('error');
      return;
    }

    // The API callback should set an auth cookie and redirect here.
    // If we got here without an error, the auth succeeded -- redirect to matches.
    setState('success');
    window.location.href = '/matches';
  }, []);

  if (state === 'loading') {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <div className="text-center">
          <div className="mx-auto mb-4 h-8 w-8 animate-spin rounded-full border-2 border-violet-500 border-t-transparent" />
          <p className="text-sm text-zinc-400">Completing sign-in...</p>
        </div>
      </main>
    );
  }

  if (state === 'error') {
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <div className="w-full max-w-sm text-center">
          <div className="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-full bg-red-500/10 text-red-400">
            <svg className="h-6 w-6" viewBox="0 0 20 20" fill="currentColor">
              <path
                fillRule="evenodd"
                d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z"
                clipRule="evenodd"
              />
            </svg>
          </div>
          <h1 className="mb-2 text-lg font-semibold text-zinc-100">Sign-in failed</h1>
          <p className="mb-6 text-sm text-zinc-400">{errorMessage || 'An unknown error occurred.'}</p>
          <a
            href="/login"
            className="inline-flex items-center justify-center rounded-xl bg-violet-600 px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-violet-500"
          >
            Try Again
          </a>
        </div>
      </main>
    );
  }

  // success state -- brief flash before redirect
  return (
    <main className="flex min-h-screen items-center justify-center">
      <p className="text-sm text-zinc-400">Redirecting...</p>
    </main>
  );
}
