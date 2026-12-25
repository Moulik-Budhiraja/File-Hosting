import type {
  FileMetadata,
  LibraryResponse,
  LibrarySummary,
  MeResponse,
  PublicUser,
  Visibility,
} from "@/lib/types";

/** A small library behind the same HTTP answers the real server gives. */

function person(id: string, username: string, role: "admin" | "member") {
  return {
    id,
    username,
    role,
    active: true,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  } satisfies PublicUser;
}

export const ada = person("u-ada", "ada", "admin");
export const sam = person("u-sam", "sam", "member");
export const kim = person("u-kim", "kim", "member");

let counter = 0;

/** Every file made later is older, so lists show them in the order written. */
export function makeFile(
  name: string,
  overrides: Partial<FileMetadata> = {},
): FileMetadata {
  counter += 1;
  const id = overrides.id ?? `F${String(counter).padStart(6, "0")}`;
  const at = new Date(Date.now() - counter * 1000).toISOString();
  return {
    id,
    name,
    size: 1024,
    mime_type: "application/zip",
    sha256: "ab".repeat(32),
    visibility: "public",
    owner_id: ada.id,
    tags: [],
    preview_url: `https://files.test/${id}`,
    raw_url: `https://files.test/raw/${id}`,
    archive: null,
    created_at: at,
    updated_at: at,
    stored_image: null,
    ...overrides,
  };
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function problem(status: number, message = "Refused"): Response {
  return json(status, { error: { code: "test", message } });
}

export interface SeenRequest {
  method: string;
  /** Path and query, as the browser sent it. */
  url: string;
  path: string;
  params: URLSearchParams;
  body: unknown;
  signal: AbortSignal | null;
}

type Answer = (request: SeenRequest) => Response | Promise<Response>;

interface Rule {
  method: string;
  matches: (request: SeenRequest) => boolean;
  answer: Answer;
  left: number;
}

const lower = (text: string) => text.toLowerCase();

export class FakeServer {
  /** What a file's own record says and a list of files leaves out. */
  readonly onlyAlone = new Map<string, Partial<FileMetadata>>();
  files: FileMetadata[];
  viewer: PublicUser | null;
  users: PublicUser[] = [ada, sam, kim];
  readonly requests: SeenRequest[] = [];
  private rules: Rule[] = [];
  private edits = 0;

  constructor(
    files: FileMetadata[] = [],
    {
      viewer = ada,
      pageSize = 0,
    }: { viewer?: PublicUser | null; pageSize?: number } = {},
  ) {
    this.files = [...files];
    this.viewer = viewer;
    this.pageSize = pageSize;
  }

  /** Files per page. Zero follows the limit the browser asks for. */
  pageSize: number;
  /** More files than are ever sent at once, as with any page size. */
  tooMany = false;

  /** Answers matching requests differently, a number of times or for good. */
  answer(
    method: string,
    path: string | ((request: SeenRequest) => boolean),
    answer: Answer,
    times = Infinity,
  ): void {
    this.rules.unshift({
      method,
      matches:
        typeof path === "function" ? path : (request) => request.path === path,
      answer,
      left: times,
    });
  }

  /** Keeps the next matching request waiting until release is called. */
  hold(
    method: string,
    path: string | ((request: SeenRequest) => boolean),
  ): { release: (answer?: Response) => void; asked: () => boolean } {
    let release!: (answer?: Response) => void;
    let asked = false;
    const gate = new Promise<Response | undefined>((resolve) => {
      release = resolve;
    });
    this.answer(
      method,
      path,
      async (request) => {
        asked = true;
        // Worked out when asked, as a slow answer would be.
        const usual = this.handle(request);
        return (await gate) ?? usual;
      },
      1,
    );
    return { release, asked: () => asked };
  }

  sent(method: string, path?: string): SeenRequest[] {
    return this.requests.filter(
      (request) =>
        request.method === method && (!path || request.path === path),
    );
  }

  private visible(file: FileMetadata): boolean {
    return (
      this.viewer?.role === "admin" ||
      file.owner_id === this.viewer?.id ||
      file.visibility !== "private"
    );
  }

  private listed(params: URLSearchParams): FileMetadata[] {
    const q = params.get("q");
    const name = params.get("name");
    const tag = params.get("tag");
    const kind = params.get("kind");
    const archive = params.get("archive");
    const pattern =
      name === null
        ? null
        : new RegExp(
            `^${name
              .replace(/[.+^${}()|\\]/gu, "\\$&")
              .replace(/\*/gu, ".*")
              .replace(/\?/gu, ".")}$`,
            "u",
          );
    return this.files
      .filter((file) => this.visible(file))
      .filter((file) => {
        const type = file.mime_type.split("/")[0];
        const kindOfFile =
          type === "image" || type === "video" ? type : "other";
        return (
          (!q ||
            [file.name, ...file.tags].some((text) =>
              lower(text).includes(lower(q)),
            )) &&
          (!pattern || pattern.test(file.name)) &&
          (!tag || file.tags.some((each) => lower(each) === lower(tag))) &&
          (params.get("untagged") !== "true" || file.tags.length === 0) &&
          (!kind || kindOfFile === kind) &&
          (!params.get("visibility") ||
            file.visibility === params.get("visibility")) &&
          (!archive || (file.archive ?? "none") === archive) &&
          (params.get("owner") !== "me" || file.owner_id === this.viewer?.id)
        );
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  private summary(params: URLSearchParams): LibrarySummary {
    const files = this.listed(params);
    const total = (list: FileMetadata[]) => ({
      count: list.length,
      bytes: list.reduce((sum, file) => sum + file.size, 0),
      last_uploaded_at: list[0]?.created_at ?? "",
    });
    const names = [...new Set(files.flatMap((file) => file.tags))];
    const untagged = files.filter((file) => file.tags.length === 0);
    return {
      count: files.length,
      bytes: total(files).bytes,
      untagged: untagged.length > 0 ? total(untagged) : null,
      tags: names.map((name) => ({
        name,
        ...total(files.filter((file) => file.tags.includes(name))),
      })),
    };
  }

  private whole(): LibraryResponse {
    if (this.tooMany || this.pageSize > 0) return { v: 1, complete: false };
    const list = this.listed(new URLSearchParams());
    const names = <T>(values: T[]) => [...new Set(values)];
    const tags = names(list.flatMap((file) => file.tags));
    const types = names(list.map((file) => file.mime_type));
    const owners = names(list.flatMap((file) => file.owner_id ?? []));
    const each = <T>(read: (file: FileMetadata) => T) => list.map(read);
    return {
      v: 1,
      complete: true,
      tags,
      types,
      owners,
      files: {
        id: each((file) => file.id),
        name: each((file) => file.name),
        size: each((file) => file.size),
        type: each((file) => types.indexOf(file.mime_type)),
        owner: each((file) => owners.indexOf(file.owner_id ?? "")),
        access: each((file) =>
          ["public", "protected", "private"].indexOf(file.visibility),
        ),
        archive: each((file) => (file.archive ? 1 : 0)),
        created: each((file) => Date.parse(file.created_at)),
        updated: each((file) => Date.parse(file.updated_at)),
        tags: each((file) => file.tags.map((tag) => tags.indexOf(tag))),
        width: each((file) => file.stored_image?.width ?? 0),
        height: each((file) => file.stored_image?.height ?? 0),
        version: each((file) => file.stored_image?.version ?? ""),
        color: each((file) =>
          file.color ? Number.parseInt(file.color.slice(1), 16) : -1,
        ),
        duration: each((file) =>
          file.duration == null ? -1 : file.duration * 1000,
        ),
      },
    };
  }

  private change(file: FileMetadata, body: Record<string, unknown>) {
    this.edits += 1;
    const tags = body.tags as
      { operation: "add" | "remove"; values: string[] } | undefined;
    const changed: FileMetadata = {
      ...file,
      visibility: (body.visibility as Visibility) ?? file.visibility,
      owner_id: (body.owner_id as string) ?? file.owner_id,
      tags: !tags
        ? file.tags
        : tags.operation === "add"
          ? [
              ...file.tags,
              ...tags.values.filter(
                (each) => !file.tags.map(lower).includes(lower(each)),
              ),
            ].sort()
          : file.tags.filter(
              (each) => !tags.values.map(lower).includes(lower(each)),
            ),
      updated_at: new Date(Date.now() + this.edits).toISOString(),
    };
    this.files = this.files.map((each) =>
      each.id === file.id ? changed : each,
    );
    return changed;
  }

  me(): MeResponse {
    return {
      user: this.viewer,
      legacy_service_credential: false,
      role: this.viewer?.role ?? "member",
    };
  }

  private handle(request: SeenRequest): Response {
    const { method, path, params } = request;
    if (!this.viewer) return problem(401, "A valid bearer token is required");
    if (path === "/api/auth/me") return json(200, this.me());
    if (path === "/api/auth/logout") return new Response(null, { status: 204 });
    if (path === "/api/users")
      return this.viewer.role === "admin"
        ? json(200, { users: this.users })
        : problem(403, "Administrator access is required");
    if (path === "/api/tags") return json(200, this.summary(params));
    if (path === "/api/library") return json(200, this.whole());
    if (path === "/api/files" && method === "GET") {
      const files = this.listed(params);
      const from = Number(params.get("cursor")?.slice(1) ?? 0);
      const to = from + (this.pageSize || Number(params.get("limit")));
      return json(200, {
        items: files.slice(from, to),
        next_cursor: to < files.length ? `c${to}` : null,
      });
    }
    if (path.startsWith("/api/files/")) {
      const file = this.files.find(
        (each) => each.id === path.slice("/api/files/".length),
      );
      if (!file || !this.visible(file))
        return problem(404, "File was not found");
      if (method === "GET")
        return json(200, { ...file, ...this.onlyAlone.get(file.id) });
      if (this.viewer.role !== "admin" && file.owner_id !== this.viewer.id)
        return problem(403, "Only the owner can change this file");
      if (method === "PATCH")
        return json(
          200,
          this.change(file, request.body as Record<string, unknown>),
        );
      this.files = this.files.filter((each) => each !== file);
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected ${method} ${request.url}`);
  }

  /** What the page's server would have put in the first HTML. */
  respond(url: string): unknown {
    const [path, query = ""] = url.split("?");
    const answer = this.handle({
      method: "GET",
      url,
      path: path!,
      params: new URLSearchParams(query),
      body: undefined,
      signal: null,
    });
    return answer.ok ? answer.json() : null;
  }

  fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const [path, query = ""] = input.split("?");
    const request: SeenRequest = {
      method: init.method ?? "GET",
      url: input,
      path: path!,
      params: new URLSearchParams(query),
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
      signal: init.signal ?? null,
    };
    this.requests.push(request);
    const rule = this.rules.find(
      (each) =>
        each.left > 0 &&
        each.method === request.method &&
        each.matches(request),
    );
    if (rule) rule.left -= 1;
    const work = Promise.resolve().then(() =>
      rule ? rule.answer(request) : this.handle(request),
    );
    const { signal } = request;
    if (!signal) return work;
    return new Promise((resolve, reject) => {
      const stop = () => reject(new DOMException("Aborted", "AbortError"));
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop);
      work.then(resolve, reject);
    });
  };
}
