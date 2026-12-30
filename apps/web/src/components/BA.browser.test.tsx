import { recordServerClock } from "@t3tools/client-runtime/clock";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import {
  HTML_RENDER_SELECTION_SCRIPT,
  injectHtmlRenderBootstrap,
} from "@t3tools/shared/htmlRender";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, commands, page, userEvent } from "vite-plus/test/browser";

// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { deriveTimelineWorking } from "~/components/ChatView.logic";
import { environmentCatalog } from "~/connection/catalog";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { isModelPickerOpen } from "~/modelPickerVisibility";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";
import {
  composerFileNeedsReattach,
  DraftId,
  readComposerDraftPrompt,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { buildMessageContext } from "~/lib/composerContextRecords";
import {
  forgetVoiceRecording,
  readVoiceRecording,
  saveVoiceRecording,
} from "~/lib/voiceRecordingStore";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  addPreparingComposerImages,
  removePreparingComposerImages,
} from "~/components/chat/preparingComposerImages";
import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import { openThreadPopout, threadPopoutWindow } from "~/threadPopoutStore";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  pushThreadEvent,
  rejectPendingCommand,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { trackPendingWorkspaceDefault } from "~/lib/draftWorkspaceDefaults";
import { act, fakeTimers, stubGlobal } from "../../test/render";

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** Accepts every attachment upload without sending its bytes, until disposed. */
function acceptAttachmentUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // Sending verifies each ready upload still exists on the server.
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    [Symbol.dispose]: () => {
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}

// One input event, where typing a key at a time takes seconds on a loaded CI runner.
const insertText = (text: string) => cdp().send("Input.insertText", { text });

/** Holds every call to `method` until `release`, then ends it with `end`, until disposed. */
class LaunchRefused extends Schema.TaggedError<LaunchRefused>()("LaunchRefused", {}) {}

function holdRpc<Input>(method: string, end: Effect.Effect<never, Error>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: Input[] = [];
  const answer = answerRpc(method, (input: Input) => {
    calls.push(input);
    return Effect.promise(() => held).pipe(Effect.andThen(end));
  });
  return { calls, release, [Symbol.dispose]: () => answer[Symbol.dispose]() };
}

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Null runs the real compression; a test sets it to hold an image in preparation.
const compression = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (...args) => {
      await compression.gate;
      return actual.prepareImageForAttachment(...args);
    },
  };
});


import "~/index.css";
const point = (el: Element, fx = 0.5, fy = 0.5) => {
  const f = (window.frameElement as HTMLElement | null)?.getBoundingClientRect() ?? { left: 0, top: 0, width: innerWidth };
  const k = f.width / innerWidth, b = el.getBoundingClientRect();
  return { x: f.left + (b.left + b.width * fx) * k, y: f.top + (b.top + b.height * fy) * k };
};
const send = (m: string, a: object) => cdp().send(m as never, a as never);
async function press(p: { x: number; y: number }, clickCount: number) {
  await send("Input.dispatchMouseEvent", { type: "mousePressed", ...p, button: "left", clickCount });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...p, button: "left", clickCount });
}
const sleep = (n: number) => new Promise((r) => setTimeout(r, n));
const path = (t: { id: string }) => `/${ENVIRONMENT_ID}/${t.id}`;

it('BA palette age',async()=>{
await page.viewport(1440,900)
const ts=['alpha','beta','gamma'].map(n=>threadWithHistory(n,1))
ts[2].items[0].text="beta in message"
using env=installFakeEnvironment(ts,{acceptCommands:true})
const base=Date.parse('2026-03-17T19:12:28Z')
using s=answerRpc(ORCHESTRATION_V2_WS_METHODS.searchThreads,()=>Effect.succeed({matches:[{threadId:ts[2].id,projectId:PROJECT_ID,source:'user',snippet:'beta in message',messageCreatedAt:new Date(base).toISOString()}]}))
await using app=await openApp(path(ts[0]))
await expect.element(page.getByText("Thread beta",{exact:true}).first()).toBeVisible()
using t=fakeTimers({toFake:['Date','setTimeout','clearTimeout']})
vi.setSystemTime(base+30000)
await userEvent.keyboard('{Control>}k{/Control}')
const input=page.getByPlaceholder("Search commands, projects, and threads...")
await expect.element(input).toBeVisible()
await userEvent.fill(input,'beta')
await act(()=>{vi.advanceTimersByTime(350)})
const opt=page.getByRole('option',{name:/Thread beta/}).first()
await expect.element(opt).toBeVisible()
await expect.element(page.getByRole('option',{name:/gamma/i}).first()).toBeVisible()
const list=()=>Array.from(document.querySelectorAll('[role=option]'),e=>e.textContent).filter(v=>v?.includes('Thread'))
console.log('BA start',JSON.stringify(list()),Date.now()-base)
await act(()=>{vi.advanceTimersByTime(300100)})
console.log('BA end',JSON.stringify(list()),Date.now()-base)
expect.soft(list().find(x=>x?.includes('gamma'))).toContain('5m ago')
expect(opt.element().textContent).toContain('5m ago')
for(const [delta,term] of [[30000,"6m ago"],[3240000,"1h ago"],[3600000,"2h ago"]]){await act(()=>{vi.advanceTimersByTime(delta)});console.log("BA step",JSON.stringify(list()));expect(opt.element().textContent).toContain(term);expect(list().find(x=>x?.includes("gamma"))).toContain(term)}
},13000)
