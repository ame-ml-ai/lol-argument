"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import type {
  DebateState,
  DebateMode,
  AgentRole,
  AgentMessage,
  Phase,
  StressTestReport,
  DebateError,
} from "@/types";
import { contextWindow, getAgentSequence } from "@/lib/agents/orchestrator";
import { saveState, loadState, clearState } from "@/lib/protocol";
import { requestHeaders, responseError, useAgentStream } from "./useAgentStream";
import { getPreferences, usePreferences } from "./preferences";
import { StressTestReportSchema } from "@/lib/report/schema";

let sequence = 0;
function messageId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${++sequence}`;
}

type Action =
  | { type: "SUBMIT_OPINION"; opinion: string; rounds: number; mode: DebateMode }
  | { type: "START_BUILD" }
  | { type: "AGENT_START"; agentRole: AgentRole; round: number; phase: Phase }
  | { type: "APPEND_TOKEN"; content: string }
  | { type: "AGENT_DONE"; agentRole: AgentRole; round: number; phase: Phase; fullContent: string }
  | { type: "ROUND_DONE"; round: number; phase: Phase } // Interactive: pause after round
  | { type: "ADD_USER_MESSAGE"; content: string; phase: Phase; round: number }
  | { type: "CONTINUE_NEXT_ROUND" } // User clicks "继续下一轮"
  | { type: "BUILD_DONE" }
  | { type: "START_FLIP" }
  | { type: "FLIP_DONE" }
  | { type: "START_DEMOLISH" }
  | { type: "DEMOLISH_DONE" }
  | { type: "START_REPORT" }
  | { type: "SET_REPORT"; report: StressTestReport }
  | { type: "SET_ERROR"; error: DebateError }
  | { type: "RESET" }
  | { type: "RESTORE"; state: DebateState };

export const initialState: DebateState = {
  phase: "idle",
  mode: "interactive",
  opinion: "",
  rounds: 3,
  transcript: [],
  pendingContent: "",
  currentRound: 0,
  currentAgent: null,
  report: null,
  error: null,
};

export function debateReducer(state: DebateState, action: Action): DebateState {
  switch (action.type) {
    case "SUBMIT_OPINION":
      return {
        ...state,
        phase: "ready_to_build",
        opinion: action.opinion,
        rounds: action.rounds,
        mode: action.mode,
        transcript: [],
        error: null,
      };

    case "START_BUILD":
      return { ...state, phase: "building", error: null };

    case "AGENT_START":
      return {
        ...state,
        currentAgent: action.agentRole,
        currentRound: action.round,
        pendingContent: "",
      };

    case "APPEND_TOKEN":
      return { ...state, pendingContent: state.pendingContent + action.content };

    case "AGENT_DONE": {
      const msg: AgentMessage = {
        id: messageId(),
        agentRole: action.agentRole,
        phase: action.phase,
        round: action.round,
        content: action.fullContent,
        timestamp: Date.now(),
      };
      return {
        ...state,
        transcript: [...state.transcript, msg],
        pendingContent: "",
        currentAgent: null,
      };
    }

    case "ROUND_DONE": {
      // Interactive mode: pause for user after round completes
      const pausePhase = action.phase === "build" ? "build_round_done" : "demolish_round_done";
      return {
        ...state,
        phase: pausePhase,
        currentRound: action.round,
        currentAgent: null,
      };
    }

    case "ADD_USER_MESSAGE": {
      const msg: AgentMessage = {
        id: messageId(),
        agentRole: "user",
        phase: action.phase,
        round: action.round,
        content: action.content,
        timestamp: Date.now(),
      };
      return { ...state, transcript: [...state.transcript, msg] };
    }

    case "CONTINUE_NEXT_ROUND": {
      // Resume from round_done to building/demolishing
      const resumePhase = state.phase === "build_round_done" ? "building" : "demolishing";
      return { ...state, phase: resumePhase };
    }

    case "BUILD_DONE":
      return { ...state, phase: "built", currentAgent: null, currentRound: 0 };

    case "START_FLIP":
      return { ...state, phase: "flipping" };

    case "FLIP_DONE":
      return { ...state, phase: "ready_to_demolish" };

    case "START_DEMOLISH":
      return { ...state, phase: "demolishing", error: null };

    case "DEMOLISH_DONE":
      return { ...state, phase: "demolished", currentAgent: null, currentRound: 0 };

    case "START_REPORT":
      return { ...state, phase: "reporting", error: null };

    case "SET_REPORT":
      return { ...state, phase: "complete", report: action.report };

    case "SET_ERROR":
      return { ...state, error: action.error, pendingContent: "", currentAgent: null };

    case "RESET":
      return { ...initialState };

    case "RESTORE":
      return action.state;

    default:
      return state;
  }
}

// Reduce each action exactly once. Async continuations and React receive the same
// immutable snapshot, even if the browser batches several turns into one render.
export function useDebate() {
  usePreferences();
  const { streamAgentTurn, isStreaming, abort } = useAgentStream();
  const stateRef = useRef(initialState);
  const [state, setState] = useState(initialState);
  const [busy, setBusy] = useState(false);
  const [storageFailed, setStorageFailed] = useState(false);
  const active = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const dispatch = useCallback((action: Action) => {
    const next = debateReducer(stateRef.current, action);
    stateRef.current = next;
    setState(next);
    if (action.type === "RESET") {
      clearState();
      setStorageFailed(false);
    } else if (action.type !== "APPEND_TOKEN" && action.type !== "AGENT_START") {
      setStorageFailed(!saveState(next));
    }
  }, []);

  const cancel = useCallback(() => {
    active.current?.abort();
    active.current = null;
    clearTimeout(timer.current);
  }, []);

  useEffect(() => {
    const saved = loadState();
    if (saved && saved.phase !== "idle" && saved.phase !== "complete") {
      dispatch({
        type: "RESTORE",
        state: {
          ...saved,
          pendingContent: "",
          currentAgent: null,
          error: null,
          phase: saved.phase === "flipping" ? "ready_to_demolish" : saved.phase,
        },
      });
    }
    return cancel;
  }, [cancel, dispatch]);

  function reset() {
    cancel();
    abort();
    setBusy(false);
    dispatch({ type: "RESET" });
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      await action(controller.signal);
    } catch {
      if (!controller.signal.aborted)
        dispatch({
          type: "SET_ERROR",
          error: {
            code: "provider_error",
            message: "请求失败，请重试。",
            retryable: true,
          },
        });
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  function payload() {
    const { settings, apiKey } = getPreferences();
    const { opinion, mode, transcript } = stateRef.current;
    return { apiKey, body: { ...settings, opinion, mode, transcript: contextWindow(transcript) } };
  }

  async function report(signal: AbortSignal) {
    dispatch({ type: "START_REPORT" });
    const { apiKey, body } = payload();
    const response = await fetch("/api/report", {
      method: "POST",
      headers: requestHeaders(apiKey),
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) {
      const error = await responseError(response);
      if (!signal.aborted) dispatch({ type: "SET_ERROR", error });
      return;
    }
    const result = StressTestReportSchema.safeParse(await response.json());
    if (signal.aborted) return;
    if (result.success) dispatch({ type: "SET_REPORT", report: result.data });
    else
      dispatch({
        type: "SET_ERROR",
        error: {
          code: "model_error",
          message: "报告格式无效，请重试。",
          retryable: true,
        },
      });
  }

  async function runPhase(phase: Phase, signal: AbortSignal) {
    const { mode, rounds } = stateRef.current;
    const agents = getAgentSequence(phase);
    for (let round = 1; round <= rounds; round++) {
      const completed = stateRef.current.transcript.filter(
        (m) => m.phase === phase && m.round === round,
      );
      const remaining = agents.filter((role) => !completed.some((m) => m.agentRole === role));
      if (!remaining.length) continue;
      for (const agentRole of remaining) {
        const turn = { phase, round, agentRole };
        const start = () => dispatch({ type: "AGENT_START", ...turn });
        start();
        const { apiKey, body } = payload();
        const fullContent = await streamAgentTurn({ ...body, ...turn, rounds }, apiKey, {
          onStart: start,
          onToken: (content) => dispatch({ type: "APPEND_TOKEN", content }),
          onError: (code, message, retryable) =>
            dispatch({ type: "SET_ERROR", error: { code, message, retryable } }),
        });
        if (signal.aborted || !fullContent) return;
        dispatch({ type: "AGENT_DONE", ...turn, fullContent });
      }
      if (mode === "interactive" && round < rounds) {
        dispatch({ type: "ROUND_DONE", phase, round });
        return;
      }
    }
    dispatch({ type: phase === "build" ? "BUILD_DONE" : "DEMOLISH_DONE" });
    if (phase === "demolish" && mode === "auto") await report(signal);
  }

  function submitOpinion(opinion: string, rounds: number, mode: DebateMode) {
    if (stateRef.current.phase === "idle")
      dispatch({ type: "SUBMIT_OPINION", opinion, rounds, mode });
  }

  function start(phase: Phase) {
    return run((signal) => {
      dispatch({ type: phase === "build" ? "START_BUILD" : "START_DEMOLISH" });
      return runPhase(phase, signal);
    });
  }

  function resumeDebate() {
    switch (stateRef.current.phase) {
      case "building":
        return start("build");
      case "demolishing":
        return start("demolish");
      case "reporting":
        return run(report);
    }
  }

  function feedback(phase: Phase, text?: string, next = false) {
    if (text?.trim())
      dispatch({
        type: "ADD_USER_MESSAGE",
        phase,
        content: text.trim(),
        round: stateRef.current.currentRound + Number(next),
      });
  }

  function continueNextRound(text?: string) {
    const { phase: paused } = stateRef.current;
    if (paused !== "build_round_done" && paused !== "demolish_round_done") return;
    const phase = paused === "build_round_done" ? "build" : "demolish";
    return run((signal) => {
      feedback(phase, text, true);
      dispatch({ type: "CONTINUE_NEXT_ROUND" });
      return runPhase(phase, signal);
    });
  }

  function finishBuildEarly(text?: string) {
    if (stateRef.current.phase !== "build_round_done" || active.current) return;
    feedback("build", text);
    dispatch({ type: "BUILD_DONE" });
  }

  function generateReportFromTranscript(text?: string) {
    if (!["demolish_round_done", "demolished"].includes(stateRef.current.phase)) return;
    return run((signal) => {
      feedback("demolish", text);
      return report(signal);
    });
  }

  function triggerFlip() {
    if (stateRef.current.phase !== "built" || active.current) return;
    dispatch({ type: "START_FLIP" });
    timer.current = setTimeout(() => dispatch({ type: "FLIP_DONE" }), 1500);
  }

  return {
    state,
    submitOpinion,
    continueNextRound,
    finishBuildEarly,
    triggerFlip,
    startBuild: () => stateRef.current.phase === "ready_to_build" && start("build"),
    startDemolish: () => stateRef.current.phase === "ready_to_demolish" && start("demolish"),
    generateReportFromTranscript,
    resumeDebate,
    retryCurrentAction: resumeDebate,
    reset,
    isStreaming,
    busy,
    storageFailed,
  };
}
