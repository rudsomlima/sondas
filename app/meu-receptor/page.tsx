'use client'

import { useEffect, useState, type ReactNode } from 'react'
import dynamic from 'next/dynamic'
import { Antenna, BatteryCharging, Cpu, Gauge, Loader2, Radio, RotateCw, SlidersHorizontal, XCircle } from 'lucide-react'
import { receiverKey } from '@/app/lib/receiverKey'
import { reportIntervalSeconds } from '@/app/lib/rdzConfigSections'
import { useReceiver } from '../painel/hooks/useReceiver'
import { useFirmwareConfig } from './hooks/useFirmwareConfig'
import { useReceiverList } from './hooks/useReceiverList'
import { CollapsibleSection } from './components/Collapsible'
import ReceiverSettingsPanel from './components/ReceiverSettingsPanel'
import LastHeardPanel from './components/LastHeardPanel'

// Cada aba só baixa o próprio código (gráficos, editor de telas) ao ser aberta.
const loading = () => <div className="panel p-5 mb-6 text-sm text-gray-400 flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> Carregando…</div>
const ReceptionQualityPanel = dynamic(() => import('./components/ReceptionQualityPanel'), { ssr: false, loading })
const FullConfigEditor = dynamic(() => import('./components/FullConfigEditor'), { ssr: false, loading })
const PowerBoostPanel = dynamic(() => import('./components/PowerBoostPanel'), { ssr: false, loading })
const BatteryChart = dynamic(() => import('./components/BatteryChart'), { ssr: false, loading })
const PowerTimeline = dynamic(() => import('./components/PowerTimeline'), { ssr: false, loading })
const FirmwareOtaPanel = dynamic(() => import('./components/FirmwareOtaPanel'), { ssr: false, loading })
const EnergyMeterPanel = dynamic(() => import('./components/EnergyMeterPanel'), { ssr: false, loading })
const BootLogPanel = dynamic(() => import('./components/BootLogPanel'), { ssr: false, loading })

const TABS = [
  { id: 'recepcao', label: 'Recepção', icon: Radio },
  { id: 'config', label: 'Configuração', icon: SlidersHorizontal },
  { id: 'energia', label: 'Energia', icon: BatteryCharging },
  { id: 'medidor', label: 'Medidor', icon: Gauge },
  { id: 'firmware', label: 'Firmware', icon: Cpu },
] as const
type TabId = typeof TABS[number]['id']

export default function MeuReceptorPage() {
  const firmware = useFirmwareConfig()
  const receivers = useReceiverList(firmware.config)
  const [powerDraft, setPowerDraft] = useState<Record<string, string> | null>(null)

  const [tab, setTab] = useState<TabId>('recepcao')
  // Aba aberta uma vez continua montada (só escondida): trocar de aba não perde
  // alterações não enviadas da configuração nem refaz as consultas.
  const [opened, setOpened] = useState<ReadonlySet<TabId>>(new Set(['recepcao']))
  const openTab = (id: TabId) => {
    setTab(id)
    setOpened(prev => prev.has(id) ? prev : new Set(prev).add(id))
    window.history.replaceState(null, '', `#${id}`)
  }
  useEffect(() => {
    const fromHash = TABS.find(t => `#${t.id}` === window.location.hash)
    if (fromHash) openTab(fromHash.id)
  }, [])

  // Cadência real do receptor: não adianta consultar mais rápido do que ele reporta.
  const reportS = reportIntervalSeconds(firmware.config?.['mqtt.report_interval'])
  const reportMs = reportS !== undefined && isFinite(reportS) && reportS > 0 ? reportS * 1000 : undefined
  const receiver = useReceiver(reportMs)

  const { settings } = receivers
  const activePrefix = settings.mqttTopicPrefix
  const key = receiverKey(activePrefix)
  // A aba Energia já mostra o efeito de mudanças de energia ainda não enviadas.
  const energyConfig = firmware.config && powerDraft ? { ...firmware.config, ...powerDraft } : firmware.config

  const panels: Record<TabId, ReactNode> = {
    recepcao: (
      <>
        {activePrefix && (
          <CollapsibleSection id="ouvidas">
            <LastHeardPanel receiverKey={key} />
          </CollapsibleSection>
        )}
        <CollapsibleSection id="recepcao">
          <ReceptionQualityPanel
            callsign={settings.uploaderCallsign}
            rxLat={settings.homeLat ?? null}
            rxLon={settings.homeLon ?? null}
            rxAltM={Number(firmware.config?.['rxalt'] ?? 0) || 0}
          />
        </CollapsibleSection>
      </>
    ),
    medidor: (
      <CollapsibleSection id="medidor">
        <EnergyMeterPanel activePrefix={activePrefix} receivers={settings.knownReceivers} />
      </CollapsibleSection>
    ),
    config: (
      <>
        {firmware.loading && loading()}
        {firmware.error && !firmware.loading && (
          <div className="panel p-5 mb-6">
            <p className="text-sm text-red-400 flex items-center gap-2"><XCircle size={14} /> {firmware.error}</p>
            <button
              onClick={() => firmware.load()}
              className="mt-3 flex items-center gap-2 px-3 py-2 bg-surface border border-border rounded-md text-xs text-gray-400 hover:text-white transition-all"
            >
              <RotateCw size={12} /> Tentar de novo
            </button>
          </div>
        )}
        {firmware.config && (
          <CollapsibleSection id="config">
            <FullConfigEditor
              config={firmware.config}
              loadedAt={firmware.loadedAt}
              applying={firmware.applying}
              applyError={firmware.applyError}
              applyResult={firmware.applyResult}
              onApply={firmware.apply}
              onPowerChanges={setPowerDraft}
            />
          </CollapsibleSection>
        )}
      </>
    ),
    energia: (
      <>
        {activePrefix && (
          <CollapsibleSection id="turbo">
            <PowerBoostPanel power={receiver.power} reportMin={Number(firmware.config?.['power.report_min']) || null} />
          </CollapsibleSection>
        )}
        <CollapsibleSection id="bateria">
          <BatteryChart
            history={receiver.batteryHistory}
            config={energyConfig}
            onDeleteDay={receiver.deleteBatteryHistoryDay}
            recording={receiver.historyRecording.batt}
            onRecordingChange={v => receiver.setHistoryRecording({ batt: v })}
          />
        </CollapsibleSection>
        <CollapsibleSection id="energia">
          <PowerTimeline
            history={receiver.powerHistory}
            config={energyConfig}
            mqttConnected={receiver.liveConnected}
            onDeleteDay={receiver.deletePowerHistoryDay}
            recording={receiver.historyRecording.power}
            onRecordingChange={v => receiver.setHistoryRecording({ power: v })}
          />
        </CollapsibleSection>
      </>
    ),
    firmware: (
      <>
        <CollapsibleSection id="firmware">
          <FirmwareOtaPanel receiverKey={key} pollMs={reportMs} />
        </CollapsibleSection>
        {activePrefix && (
          <CollapsibleSection id="reinicios">
            <BootLogPanel receiverKey={key} />
          </CollapsibleSection>
        )}
      </>
    ),
  }

  return (
    <div className="p-6 max-w-3xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-white flex items-center gap-2">
          <Antenna size={22} className="text-blue-400" />
          Meu Receptor
        </h1>
        <p className="text-gray-400 text-sm mt-1">Recepção, configuração, energia e firmware do rdzTTGOsonde</p>
      </div>

      <CollapsibleSection id="receptor">
        <ReceiverSettingsPanel
          settings={settings}
          updateSettings={receivers.update}
          firmwareConfig={firmware.config}
          knownReceivers={settings.knownReceivers}
          onRenameReceiver={receivers.rename}
          onForgetReceiver={receivers.forget}
          onSwitchReceiver={receivers.switchTo}
          onAddReceiver={receivers.addManually}
          onEditFirmwareConfig={() => openTab('config')}
        />
      </CollapsibleSection>

      <div role="tablist" aria-label="Seções do receptor" className="flex gap-1 mb-6 border-b border-border overflow-x-auto overflow-y-hidden">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            id={`tab-${id}`}
            role="tab"
            aria-selected={tab === id}
            aria-controls={`painel-${id}`}
            onClick={() => openTab(id)}
            className={`flex items-center gap-2 px-3 py-2 text-sm whitespace-nowrap border-b-2 -mb-px transition-colors ${
              tab === id ? 'border-blue-400 text-white' : 'border-transparent text-gray-400 hover:text-white'
            }`}
          >
            <Icon size={14} /> {label}
          </button>
        ))}
      </div>

      {TABS.map(({ id }) => opened.has(id) && (
        <div key={id} id={`painel-${id}`} role="tabpanel" aria-labelledby={`tab-${id}`} hidden={tab !== id}>
          {panels[id]}
        </div>
      ))}
    </div>
  )
}
