"use client";

export default function ErrorBoundary({ reset }: { reset: () => void }) {
  return (
    <main className="m-auto space-y-4 text-center">
      <p role="alert">页面出现错误，请重试。</p>
      <button className="rounded border px-4 py-2" onClick={reset}>
        重试
      </button>
    </main>
  );
}
