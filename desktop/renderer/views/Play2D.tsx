import { useState } from 'react';
import { ActionButton, Empty } from '../ui';

/** A 2D game made by an agent, running offline in a frame of its own (see protocols.ts). */
export function Play2D({ projectId, hasGame }: { projectId: string; hasGame: boolean }) {
  const [version, setVersion] = useState(0);
  if (!hasGame) {
    return (
      <div className="page">
        <Empty title="No game yet">The agent writes the game into the project’s web folder. Ask for it in the chat, then play it here.</Empty>
      </div>
    );
  }
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Play</h1>
          <p className="muted">Click the game, then use the keyboard or mouse as the game describes.</p>
        </div>
        <div className="row">
          <ActionButton run={async () => setVersion((v) => v + 1)}>Restart</ActionButton>
          <ActionButton run={() => window.studio.invoke('projects:openFolder', projectId).then(() => undefined)}>Open folder</ActionButton>
        </div>
      </header>
      <div className="play2d">
        <iframe
          key={version}
          title="The game"
          src={`gg-game://game/${projectId}/index.html?v=${version}`}
          sandbox="allow-scripts allow-same-origin allow-pointer-lock"
        />
      </div>
    </div>
  );
}
