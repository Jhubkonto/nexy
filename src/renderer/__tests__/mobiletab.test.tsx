import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MobileTab } from '../components/settings/MobileTab'
import { setupMockApi } from '../../test/mocks/api'

vi.mock('qrcode', () => ({
  default: { toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,apk-download') },
}))

describe('MobileTab', () => {
  it('shows how a new Android device obtains and installs the published APK', async () => {
    setupMockApi()
    render(
      <MobileTab
        mobileEnabled
        mobileQr="data:image/png;base64,pairing"
        mobileClients={0}
        mobileLoading={false}
        mobileLocalIp="192.168.1.100"
        mobilePairingUrl="wss://192.168.1.100:4567"
        urlProfiles={[]}
        onSaveProfiles={vi.fn()}
        onToggle={vi.fn()}
        onRegenerateToken={vi.fn()}
        onRefreshStatus={vi.fn()}
        fcmStatus={null}
        fcmVerification={{ state: 'unknown' }}
        fcmJsonDraft=""
        fcmSaving={false}
        fcmError={null}
        onSetFcmJsonDraft={vi.fn()}
        onSaveFcmServiceAccount={vi.fn()}
        onVerifyFcmConfig={vi.fn()}
        androidFirebaseStatus={null}
        androidFirebaseImporting={false}
        androidFirebaseError={null}
        onImportAndroidFirebaseClient={vi.fn()}
        androidUpdateManifest={{
          versionCode: 42,
          versionName: '1.0.42',
          commitSha: 'abc1234',
          changelog: '',
          checksum: 'checksum',
          artifactUrl: 'http://192.168.1.100:12345/android/nexy.apk',
          publishedAt: Date.now(),
        }}
        onOpenAndroidBuild={vi.fn()}
        autoStartEnabled={false}
        onToggleAutoStart={vi.fn()}
        androidDebugLog={false}
        onToggleAndroidDebugLog={vi.fn()}
      />,
    )

    expect(screen.getByText('Install Nexy on a new Android device')).toBeInTheDocument()
    expect(await screen.findByAltText('Android APK download QR code')).toBeInTheDocument()
    expect(screen.getByText('http://192.168.1.100:12345/android/nexy.apk')).toBeInTheDocument()
    expect(screen.getByText(/allow installs from the browser/i)).toBeInTheDocument()
    expect(screen.queryByText(/Play Store/i)).not.toBeInTheDocument()
  })
})
