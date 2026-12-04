/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {AbsoluteSourceSpan, ParseSourceSpan, PropertyRead, TmplAstNode} from '@angular/compiler';
import {findFirstMatchingNode} from '@angular/compiler-cli/private/hybrid_analysis';
import ts from 'typescript';

import {getTargetAtPosition, TargetNodeKind} from './template_target';

function findFirstMatchingNodeForSourceSpan(
  tcb: ts.Node,
  sourceSpan: ParseSourceSpan | AbsoluteSourceSpan,
): ts.Node | null {
  return findFirstMatchingNode(tcb, {
    withSpan: sourceSpan,
    filter: (node: ts.Node): node is ts.Node => true,
  });
}

/**
 * TCB nodes for the template at a given position, including the TCB node of the component.
 */
export interface TcbNodesInfoForTemplate {
  componentTcbNode: ts.Node;
  nodes: ts.Node[];
}

/**
 * Return the nodes in `TCB` of the node at the specified cursor `position`.
 */
export function getTcbNodesOfTemplateAtPosition(
  templateNodes: TmplAstNode[],
  position: number,
  tcb: ts.Node,
): TcbNodesInfoForTemplate | null {
  const target = getTargetAtPosition(templateNodes, position);
  if (target === null) {
    return null;
  }
  const tcbNodes: Array<ts.Node | null> = [];
  if (target.context.kind === TargetNodeKind.RawExpression) {
    const targetNode = target.context.node;
    if (targetNode instanceof PropertyRead) {
      const tsNode = findFirstMatchingNode(tcb, {
        withSpan: targetNode.nameSpan,
        filter: (node): node is ts.PropertyAccessExpression => ts.isPropertyAccessExpression(node),
      });
      tcbNodes.push(tsNode?.name ?? null);
    } else {
      tcbNodes.push(findFirstMatchingNodeForSourceSpan(tcb, target.context.node.sourceSpan));
    }
  } else if (target.context.kind === TargetNodeKind.TwoWayBindingContext) {
    const targetNodes = target.context.nodes
      .map((n) => n.sourceSpan)
      .map((node) => findFirstMatchingNodeForSourceSpan(tcb, node));
    tcbNodes.push(...targetNodes);
  } else {
    tcbNodes.push(findFirstMatchingNodeForSourceSpan(tcb, target.context.node.sourceSpan));
  }

  return {
    nodes: tcbNodes.filter((n): n is ts.Node => n !== null),
    componentTcbNode: tcb,
  };
}
