import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Home from "@/app/page";
import ErrorBoundary from "@/app/error";
import { InputForm } from "@/components/InputForm";
import { AgentMessage } from "@/components/AgentMessage";
import { ProgressIndicator } from "@/components/ProgressIndicator";
import { Report, formatAsMarkdown } from "@/components/Report";
import { useSettings } from "@/hooks/useSettings";
import { useApiKey } from "@/hooks/useApiKey";
import { initialState } from "@/hooks/useDebate";
import { loadState, saveState, serializeEvent } from "@/lib/protocol";
import { message, report } from "./fixtures";

const config = { serverKeys: { openai: false, anthropic: false, custom: false }, local: false };
const fetchMock = vi.fn();
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "fetch",
    fetchMock.mockReset().mockImplementation(async (url, init) => {
      if (url === "/api/config") return Response.json(config);
      if (url === "/api/report") return Response.json(report);
      const { agentRole } = JSON.parse(init.body);
      return new Response(serializeEvent({ type: "agent_done", fullContent: agentRole }));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("synchronizes settings and clears credentials on endpoint changes", () => {
  localStorage.setItem("lol-argument-settings", '{"provider":"custom","model":42,"__proto__":{}}');
  localStorage.setItem("lol-argument-api-key", "legacy");
  const a = renderHook(useSettings);
  const b = renderHook(useSettings);
  const key = renderHook(useApiKey);
  expect(a.result.current.settings.provider).toBe("anthropic");
  expect(localStorage.getItem("lol-argument-api-key")).toBeNull();
  act(() => {
    a.result.current.updateSettings({ provider: "custom", baseURL: "https://example.org" });
    key.result.current.setApiKey("test-key");
  });
  expect(b.result.current.settings.provider).toBe("custom");
  expect(key.result.current.hasKey).toBe(true);
  expect(localStorage.getItem("lol-argument-settings")).not.toContain("test-key");
  act(() => b.result.current.updateSettings({ baseURL: "https://other.example" }));
  expect(key.result.current.hasKey).toBe(false);
  act(() => {
    key.result.current.setApiKey("key");
    localStorage.setItem("lol-argument-settings", '{"provider":"openai","model":"gpt-4o"}');
    window.dispatchEvent(new StorageEvent("storage"));
  });
  expect(a.result.current.settings.provider).toBe("openai");
  expect(key.result.current.apiKey).toBe("");
  act(() => key.result.current.clearApiKey());
});

it("hydrates the default snapshot then loads validated session credentials", async () => {
  const key = renderHook(useApiKey);
  act(() => key.result.current.setApiKey("stored"));
  key.unmount();
  const element = <InputForm available={false} onSubmit={vi.fn()} />;
  const container = document.createElement("div");
  container.innerHTML = renderToString(element);
  expect(container.textContent).toContain("需要 API Key");
  document.body.append(container);
  const errors = vi.spyOn(console, "error");
  await act(async () => {
    render(element, { container, hydrate: true });
  });
  expect(container.textContent).not.toContain("需要 API Key");
  expect(errors).not.toHaveBeenCalled();
});

it("allows a configured server key without a browser key", async () => {
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...config, serverKeys: { ...config.serverKeys, anthropic: true } }),
  );
  render(<Home />);
  fireEvent.change(screen.getByPlaceholderText(/输入你的观点/), { target: { value: "test" } });
  fireEvent.click(screen.getByText("自动模式"));
  fireEvent.click(screen.getByText("5 轮"));
  await waitFor(() => expect(screen.getByText("提交观点").hasAttribute("disabled")).toBe(false));
  fireEvent.click(screen.getByText("提交观点"));
  expect(loadState()).toMatchObject({ opinion: "test", rounds: 5, mode: "auto" });
});

it("removes the thinking setting when the checkbox is cleared", async () => {
  const user = userEvent.setup();
  render(<InputForm available={false} onSubmit={vi.fn()} />);
  await user.click(screen.getByText("设置"));
  await user.click(screen.getByText("Custom"));
  const checkbox = screen.getByLabelText(/Thinking/);
  await user.click(checkbox);
  expect(localStorage.getItem("lol-argument-settings")).toContain('"thinking":true');
  await user.click(checkbox);
  expect(localStorage.getItem("lol-argument-settings")).not.toContain("thinking");
});

it("uses the newly saved custom settings for the first turn and completes an interactive debate", async () => {
  const user = userEvent.setup();
  render(<Home />);
  await user.type(screen.getByPlaceholderText(/输入你的观点/), "opinion");
  expect(screen.getByText("提交观点").hasAttribute("disabled")).toBe(true);
  await user.click(screen.getByText("设置"));
  await user.click(screen.getByText("OpenAI"));
  const input = screen.getByPlaceholderText("claude-sonnet-4-6") as HTMLInputElement;
  expect(input.value).toBe("gpt-4o");
  await user.click(screen.getByText("Custom"));
  fireEvent.change(input, { target: { value: "vendor/test" } });
  fireEvent.change(screen.getByPlaceholderText(/localhost/), {
    target: { value: "https://example.org/v1" },
  });
  await user.click(screen.getByLabelText(/Thinking/));
  await user.click(screen.getByText("显示"));
  await user.type(screen.getByPlaceholderText(/sk-ant/), "client");
  await user.click(screen.getByText("保存"));
  await user.click(screen.getByText("提交观点"));
  await user.click(screen.getByText("开始构建"));
  await screen.findByText("继续第 2 轮");
  const init = fetchMock.mock.calls[1][1];
  expect(init.headers["X-API-Key"]).toBe("client");
  expect(JSON.parse(init.body)).toMatchObject({
    provider: "custom",
    model: "vendor/test",
    baseURL: "https://example.org/v1",
    thinking: true,
  });
  await user.type(screen.getByPlaceholderText(/反馈/), "more");
  await user.click(screen.getByText("继续第 2 轮"));
  await screen.findByText("8/12");
  await user.click(screen.getByText("够了，准备翻转"));
  vi.useFakeTimers();
  fireEvent.click(screen.getByText(/我觉得够强了/));
  expect(screen.getByText("翻 转")).toBeTruthy();
  act(() => vi.advanceTimersByTime(1500));
  vi.useRealTimers();
  await user.click(screen.getByText("开始反驳"));
  await user.type(await screen.findByPlaceholderText(/你的反驳/), "final comment");
  await user.click(screen.getByText("够了，生成报告"));
  expect(await screen.findByText("verdict")).toBeTruthy();
  expect(JSON.parse(fetchMock.mock.calls.at(-1)?.[1].body).transcript.at(-1).content).toBe(
    "final comment",
  );
  await user.click(screen.getByText("重新测试"));
  expect(screen.getByText("提交观点")).toBeTruthy();
});

it("resumes and retries through the page controls", async () => {
  saveState({ ...initialState, opinion: "x", phase: "building", transcript: [message] });
  render(<Home />);
  fetchMock.mockResolvedValueOnce(new Response("private", { status: 400 }));
  fireEvent.click(screen.getByText("继续辩论"));
  fireEvent.click(await screen.findByText("重试"));
  expect(await screen.findByText("继续第 2 轮")).toBeTruthy();
});

it("shares server key availability between resume and error settings", async () => {
  saveState({ ...initialState, opinion: "x", phase: "building", transcript: [message] });
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...config, serverKeys: { ...config.serverKeys, anthropic: true } }),
  );
  render(<Home />);
  expect(screen.queryByText("需要 API Key")).toBeNull();
  fireEvent.click(screen.getByText("设置"));
  fireEvent.click(screen.getByText("OpenAI"));
  expect(await screen.findByText("需要 API Key")).toBeTruthy();
  fireEvent.click(screen.getByText("Anthropic"));
  expect(screen.queryByText("需要 API Key")).toBeNull();
  fetchMock.mockResolvedValueOnce(new Response("private", { status: 400 }));
  fireEvent.click(screen.getByText("继续辩论"));
  await screen.findByText("重试");
  expect(screen.getByText("设置")).toBeTruthy();
  expect(screen.queryByText("需要 API Key")).toBeNull();
  expect(fetchMock.mock.calls.filter(([url]) => url === "/api/config")).toHaveLength(1);
});

it("renders streaming notes and partial tags safely, with a static active ring", () => {
  const { container, rerender } = render(
    <AgentMessage
      agentRole="logician"
      round={1}
      phase="build"
      isStreaming
      content="[[WORKLOG]]notes[[/WORKLOG]][[ANSWER]]answer[[/ANS"
    />,
  );
  expect(container.textContent).not.toContain("[[");
  expect(screen.getByText("notes")).toBeTruthy();
  expect(screen.getByText("answer")).toBeTruthy();
  expect(container.querySelector(".ring-amber-500")).toBeTruthy();
  rerender(<AgentMessage agentRole="user" phase="build" round={1} content="[[ANSWER]]" />);
  expect(screen.getByText("[[ANSWER]]")).toBeTruthy();
});

it("bounds progress and presents a recoverable error boundary", () => {
  const props = { totalRounds: 1, currentRound: 1, currentAgent: null, totalTurns: 4 };
  const { container, rerender } = render(
    <ProgressIndicator {...props} phase="build" completedTurns={9} />,
  );
  expect(container.querySelector<HTMLElement>("[style]")?.style.width).toBe("100%");
  rerender(<ProgressIndicator {...props} phase="demolish" completedTurns={-1} />);
  expect(container.querySelector<HTMLElement>("[style]")?.style.width).toBe("0%");
  const reset = vi.fn();
  rerender(<ErrorBoundary reset={reset} />);
  fireEvent.click(screen.getByText("重试"));
  expect(reset).toHaveBeenCalledOnce();
});

it("escapes Markdown and handles clipboard failure, success and delayed download cleanup", async () => {
  const md = formatAsMarkdown({ ...report, originalOpinion: "one\r\n# two", conclusion: "<b>*" });
  expect(md).toContain("> one\n> \\# two");
  expect(md).toContain("\\<b\\>\\*");
  const writeText = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  render(<Report report={report} opinion="opinion" transcript={[message]} rounds={1} />);
  fireEvent.click(screen.getByText("复制为 Markdown"));
  await screen.findByText(/复制失败/);
  fireEvent.click(screen.getByText("复制为 Markdown"));
  await screen.findByText("已复制");
  vi.useFakeTimers();
  URL.createObjectURL = vi.fn(() => "blob:report");
  URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  fireEvent.click(screen.getByText("下载 JSON"));
  expect(click).toHaveBeenCalledOnce();
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1000);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:report");
});
