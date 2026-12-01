import TermsScreen from './terms';

export default function PrivacyPolicyScreen({ onBack }: { onBack?: () => void } = {}) {
  return <TermsScreen kind="privacy" onBack={onBack} />;
}
