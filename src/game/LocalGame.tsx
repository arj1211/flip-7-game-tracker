import { useEffect, useState } from 'react'
import { LocalSession, type LocalGameConfig } from './localSession'
import GameTable from './GameTable'

export type { LocalGameConfig }

/** Bots + local pass-and-play: engine runs on this device via LocalSession. */
export default function LocalGame({
  config,
  onExit,
}: {
  config: LocalGameConfig
  onExit: () => void
}) {
  const [session] = useState(() => new LocalSession(config))
  const [, setVersion] = useState(0)
  const refresh = () => setVersion((v) => v + 1)

  // Drive bots with a short delay so humans can follow the action.
  useEffect(() => {
    if (!session.awaitingBot) return
    const timer = window.setTimeout(() => {
      if (session.botStep()) refresh()
    }, 700)
    return () => window.clearTimeout(timer)
  })

  return (
    <GameTable
      state={session.publicState}
      localPlayerIds={session.localPlayerIds}
      passAndPlay={config.passAndPlay}
      onHit={(id) => {
        session.dispatch({ playerId: id, action: 'hit' })
        refresh()
      }}
      onStay={(id) => {
        session.dispatch({ playerId: id, action: 'stay' })
        refresh()
      }}
      onChooseTarget={(chooser, target) => {
        session.dispatch({ playerId: chooser, action: 'target', targetId: target })
        refresh()
      }}
      onNextRound={() => {
        session.dispatch({ action: 'nextRound' })
        refresh()
      }}
      onRematch={() => {
        session.dispatch({ action: 'rematch' })
        refresh()
      }}
      onExit={onExit}
    />
  )
}
