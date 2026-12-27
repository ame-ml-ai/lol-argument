import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initialState, useDebate } from "@/hooks/useDebate";
import { saveState, serializeEvent } from "@/lib/protocol";
import { message, report } from "./fixtures";
import type { TurnRequest } from "@/types";

const calls: TurnRequest[] = [];
const fetchMock = vi.fn();
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  calls.length = 0;
  vi.useFakeTimers();
  fetchMock.mockReset().mockImplementation(async (url, init) => {
    const data: TurnRequest = JSON.parse(init.body);
    calls.push(data);
    if (url === "/api/report") return Response.json(report);
    return new Response(
      serializeEvent({
        type: "agent_start",
        agentRole: data.agentRole,
        phase: data.phase,
        round: data.round,
      }) +
        serializeEvent({ type: "token", content: "token" }) +
        serializeEvent({ type: "agent_done", fullContent: data.agentRole }),
    );
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("serializes rapid clicks and includes each preceding agent in the automatic report", async () => {
  const { result } = renderHook(useDebate);
  await act(async () => {
    result.current.submitOpinion("x", 2, "auto");
    await Promise.all([result.current.startBuild(), result.current.startBuild()]);
  });
  expect(result.current.state.phase).toBe("built");
  expect(calls).toHaveLength(8);
  await act(async () => {
    result.current.triggerFlip();
    vi.advanceTimersByTime(1500);
    await result.current.startDemolish();
  });
  expect(result.current.state.phase).toBe("complete");
  expect(calls).toHaveLength(17);
  calls.forEach((call, index) => expect(call.transcript).toHaveLength(index));
  expect(calls.at(-1)?.transcript.at(-1)?.content).toBe("deconstructor");
  expect(result.current.state.report).toEqual(report);
});

it("attaches feedback to the next round and includes early-finish comments in both phases", async () => {
  const { result } = renderHook(useDebate);
  await act(async () => {
    result.current.submitOpinion("x", 3, "interactive");
    await result.current.startBuild();
    await result.current.continueNextRound("second");
    result.current.finishBuildEarly("last build");
    result.current.triggerFlip();
    vi.advanceTimersByTime(1500);
    await result.current.startDemolish();
    await result.current.generateReportFromTranscript("last attack");
  });
  expect(calls[4].transcript.at(-1)).toMatchObject({
    agentRole: "user",
    round: 2,
    content: "second",
  });
  expect(calls[8].transcript.at(-1)?.content).toBe("last build");
  expect(calls.at(-1)?.transcript.at(-1)?.content).toBe("last attack");
  expect(result.current.state.phase).toBe("complete");
});

it("restores partial turns and retries at the failed agent", async () => {
  saveState({ ...initialState, opinion: "x", phase: "building", transcript: [message] });
  const { result } = renderHook(useDebate);
  fetchMock.mockResolvedValueOnce(new Response("secret", { status: 401 }));
  await act(async () => {
    await result.current.resumeDebate();
  });
  expect(result.current.state.error?.message).not.toContain("secret");
  expect(result.current.busy).toBe(false);
  await act(async () => {
    await result.current.retryCurrentAction();
  });
  expect(calls[0].agentRole).toBe("empiricist");
  expect(result.current.state.transcript).toHaveLength(4);
  expect(result.current.state.phase).toBe("build_round_done");
});

it("cancels flip on reset and ignores old report responses", async () => {
  saveState({ ...initialState, opinion: "x", phase: "built", transcript: [message] });
  const { result, unmount } = renderHook(useDebate);
  act(() => {
    result.current.triggerFlip();
    result.current.reset();
    vi.advanceTimersByTime(2000);
  });
  expect(result.current.state.phase).toBe("idle");
  unmount();
  saveState({ ...initialState, opinion: "x", phase: "reporting", transcript: [message] });
  const next = renderHook(useDebate);
  await act(async () => {
    const pending = next.result.current.resumeDebate();
    next.result.current.reset();
    await pending;
  });
  expect(fetchMock.mock.calls.at(-1)?.[1].signal.aborted).toBe(true);
  expect(next.result.current.state.phase).toBe("idle");
});

it("handles malformed reports, network failures, HTTP errors and explicit retry", async () => {
  saveState({ ...initialState, opinion: "x", phase: "reporting", transcript: [message] });
  const { result } = renderHook(useDebate);
  fetchMock
    .mockResolvedValueOnce(Response.json({ ...report, blindSpots: [null] }))
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce(new Response("bad", { status: 502 }));
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await result.current.retryCurrentAction();
    });
    expect(result.current.state.error).toBeTruthy();
    expect(result.current.state.report).toBeNull();
  }
  await act(async () => {
    await result.current.retryCurrentAction();
  });
  expect(result.current.state.phase).toBe("complete");
});

it("aborts on unmount and never advances a stale turn after reset", async () => {
  const { result, unmount } = renderHook(useDebate);
  await act(async () => {
    result.current.submitOpinion("x", 1, "auto");
    const pending = result.current.startBuild();
    result.current.reset();
    await pending;
  });
  expect(result.current.state).toEqual(initialState);
  act(() => {
    result.current.submitOpinion("x", 1, "interactive");
    void result.current.startBuild();
  });
  unmount();
  expect(fetchMock.mock.calls.at(-1)?.[1].signal.aborted).toBe(true);
});
