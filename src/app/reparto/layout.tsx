import { BranchProvider } from "@/contexts/BranchContext";
import { RegisterProvider } from "@/contexts/RegisterContext";
import OfflineSyncStatus from "@/components/OfflineSyncStatus";

export default function RepartoLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <BranchProvider>
      <RegisterProvider>
        {children}
        <OfflineSyncStatus />
      </RegisterProvider>
    </BranchProvider>
  );
}
