import { act } from "@testing-library/react";

import type { FileMetadata } from "@/lib/types";

/** Stands in for XMLHttpRequest, so a test decides how each upload goes. */
export class FakeUpload {
  static all: FakeUpload[] = [];

  /** Uploads the browser started and nobody stopped or answered. */
  static get open(): FakeUpload[] {
    return FakeUpload.all.filter((each) => each.state === "open");
  }

  state: "new" | "open" | "answered" | "aborted" = "new";
  method = "";
  url = "";
  headers: Record<string, string> = {};
  body: unknown = null;
  status = 0;
  responseText = "";
  upload: { onprogress: ((event: { loaded: number }) => void) | null } = {
    onprogress: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor() {
    FakeUpload.all.push(this);
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  send(body: unknown): void {
    this.body = body;
    this.state = "open";
  }

  abort(): void {
    if (this.state === "open") this.state = "aborted";
  }

  get params(): URLSearchParams {
    return new URLSearchParams(this.url.split("?")[1]);
  }

  progress(loaded: number): void {
    act(() => this.upload.onprogress?.({ loaded }));
  }

  answer(status: number, body: unknown = null): void {
    this.state = "answered";
    this.status = status;
    this.responseText = typeof body === "string" ? body : JSON.stringify(body);
    act(() => this.onload?.());
  }

  store(file: FileMetadata): void {
    this.answer(201, file);
  }

  lose(): void {
    this.state = "answered";
    act(() => this.onerror?.());
  }
}
