import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";

import { makeFile } from "@/testing/fake-server";
import { DeleteDialog } from "./DeleteDialog";

afterEach(cleanup);

function open(names: string[], answer: Promise<string | null> | null = null) {
  const onDelete = vi.fn(() => answer ?? Promise.resolve(null));
  const onClose = vi.fn();
  render(
    <DeleteDialog
      files={names.map((name) => makeFile(name, { created_at: createdAt }))}
      clock={{ now: Date.parse("2026-12-25T12:00:00Z"), timeZone: "UTC" }}
      onClose={onClose}
      onDelete={onDelete}
    />,
  );
  return { onDelete, onClose };
}

const createdAt = "2026-12-22T10:42:00.000Z";
const field = () => screen.getByRole<HTMLInputElement>("textbox");
const confirm = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: /^Delet/u });

test("only the exact name lets the file be deleted", async () => {
  const { onDelete } = open(["Report 1.pdf"]);
  expect(
    screen.getByRole("dialog", { name: "Delete Report 1.pdf?" }),
  ).toBeTruthy();
  expect(screen.getByText(/cannot be undone/u)).toBeTruthy();
  expect(document.activeElement).toBe(field());
  for (const text of ["", "Report 1", "report 1.pdf", "Report 1.pdf.bak"]) {
    fireEvent.change(field(), { target: { value: text } });
    expect(confirm().disabled, text).toBe(true);
    fireEvent.submit(field().form!);
  }
  expect(onDelete).not.toHaveBeenCalled();
  fireEvent.change(field(), { target: { value: "Report 1.pdf" } });
  await userEvent.keyboard("{Enter}");
  expect(onDelete).toHaveBeenCalledOnce();
});

test.each([
  // A Mac writes this space before AM and PM in every screenshot's name.
  [
    "a Mac screenshot",
    "Screenshot at 3.04.05\u202fPM.png",
    "Screenshot at 3.04.05 PM.png",
  ],
  ["an accent stored as two letters", "Re\u0301sume\u0301.pdf", "Résumé.pdf"],
  ["two spaces, which show as one", "a  b.txt", "a b.txt"],
])("%s can be typed on a keyboard", (_, name, typed) => {
  open([name]);
  fireEvent.change(field(), { target: { value: typed } });
  expect(confirm().disabled).toBe(false);
});

test("several files are named, since some may be out of sight", () => {
  open(["a.zip", "b.zip", "c.zip"]);
  expect(
    screen.getAllByRole("listitem").map((item) => item.textContent),
  ).toEqual(["a.zip", "b.zip", "c.zip"]);
  fireEvent.change(field(), { target: { value: "3" } });
  expect(confirm().disabled).toBe(false);
});

test("files of the same name also show when they were uploaded", () => {
  open(["a.zip", "a.zip"]);
  expect(
    screen.getAllByRole("listitem").map((item) => item.textContent),
  ).toEqual(["a.zipTue, 10:42 AM", "a.zipTue, 10:42 AM"]);
});

test("while deleting, nothing closes it and the outcome is shown", async () => {
  let finish!: (problem: string | null) => void;
  const { onClose, onDelete } = open(
    ["a.zip"],
    new Promise((done) => (finish = done)),
  );
  await userEvent.type(field(), "a.zip{Enter}");
  expect(confirm().textContent).toBe("Deleting…");
  await userEvent.keyboard("{Escape}");
  fireEvent.submit(field().form!);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled,
  ).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
  expect(onDelete).toHaveBeenCalledOnce();

  await act(async () => finish("The file is still there."));
  expect(screen.getByRole("alert").textContent).toBe(
    "The file is still there.",
  );
  expect(confirm().disabled).toBe(false);
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onClose).toHaveBeenCalledOnce();
});
