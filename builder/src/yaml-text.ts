// Writing YAML back after a form changed part of it, as near to how it was as yaml does.
import { isScalar, Scalar, type Document } from "yaml";

/** `was` is the text it's from. */
export function yamlText(doc: Document, was: string): string {
  return doc.toString({ lineWidth: 0, flowCollectionPadding: false, indentSeq: !/^\w+:[ \t]*\r?\n- /m.test(was) });
}

/** Sets a value that's text. Quoted only if it needs to be, and on lines of its own if it has several. */
export function setText(doc: Document, path: (string | number)[], value: string): void {
  if (doc.getIn(path) === value) return;
  doc.setIn(path, value);
  const node = doc.getIn(path, true);
  if (isScalar(node)) node.type = value.includes("\n") ? Scalar.BLOCK_LITERAL : Scalar.PLAIN;
}
