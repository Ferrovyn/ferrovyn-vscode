const vscode = require('vscode');

let dispose;

exports.activate = async context => {
  const { activate } = await import('./vscode.mjs');
  dispose = activate(vscode, context);
};

exports.deactivate = () => dispose?.();
