import type { PhrasingContent, Root } from "mdast";
import { visit } from "unist-util-visit";
import { WIKI_EVIDENCE_LINK } from "../shared/wiki-evidence-link";

const citation = (node?: PhrasingContent) => node?.type === "link" && node.url.startsWith(WIKI_EVIDENCE_LINK);

/** Source chips carry their own spacing. Preserve separators in the surrounding prose. */
export function readerCitationSpacing() {
  return (tree: Root) => visit(tree, node => {
    if (node.type !== "paragraph" && node.type !== "heading" && node.type !== "tableCell") return;
    node.children = node.children.flatMap((child, index, siblings) => {
      if (child.type !== "text" || !citation(siblings[index - 1])) return [child];
      const following = siblings[index + 1];
      if (citation(following) && /^\s*[·•・]+\s*$/u.test(child.value)) return [{ ...child, value: " " }];
      const value = following ? child.value : child.value.replace(/\s*[·•・]+\s*$/u, "");
      return value ? [{ ...child, value }] : [];
    });
  });
}
