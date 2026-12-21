import { definePlugin, defineRule, type Context, type ESTree } from 'vite-plus/lint/plugins';

function unwrapParenthesizedExpression(expression: ESTree.Expression): ESTree.Expression {
  let current = expression;
  while (current.type === 'ParenthesizedExpression') {
    current = current.expression;
  }
  return current;
}

function isTypeAssertionNode(expression: ESTree.Expression): boolean {
  return expression.type === 'TSAsExpression' || expression.type === 'TSTypeAssertion';
}

function reportIfDoubleAssertion(
  context: Context,
  node: ESTree.TSAsExpression | ESTree.TSTypeAssertion,
): void {
  const innerExpression = unwrapParenthesizedExpression(node.expression);
  if (isTypeAssertionNode(innerExpression)) {
    context.report({
      node,
      messageId: 'forbiddenDoubleAssertion',
    });
  }
}

const noCommentsRule = defineRule({
  meta: {
    type: 'problem',
    messages: {
      forbiddenComment:
        'Comments are prohibited. Use self-explanatory identifiers, explicit types, and small named functions.',
    },
  },
  create(context) {
    return {
      Program(program) {
        for (const comment of program.comments) {
          if (comment.type === 'Shebang') {
            continue;
          }
          context.report({
            node: comment,
            messageId: 'forbiddenComment',
          });
        }
      },
    };
  },
});

const noDoubleTypeAssertionRule = defineRule({
  meta: {
    type: 'problem',
    messages: {
      forbiddenDoubleAssertion:
        'Double type assertions (such as `as unknown as T`) are prohibited. Declare missing upstream types in types/upstream.d.ts or narrow properly.',
    },
  },
  create(context) {
    return {
      TSAsExpression(node) {
        reportIfDoubleAssertion(context, node);
      },
      TSTypeAssertion(node) {
        reportIfDoubleAssertion(context, node);
      },
    };
  },
});

export default definePlugin({
  meta: {
    name: 'project',
  },
  rules: {
    'no-comments': noCommentsRule,
    'no-double-type-assertion': noDoubleTypeAssertionRule,
  },
});
