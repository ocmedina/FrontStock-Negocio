'use client';

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { getActiveRegisters, getUserAssignedRegister, type Register } from '@/app/actions/registerActions';
import toast from 'react-hot-toast';
import { useBranch } from '@/contexts/BranchContext';
import { cacheOfflineSnapshot, loadOfflineSnapshot } from '@/lib/offlineStorage';

interface RegisterContextType {
  registers: Register[];
  activeRegister: Register | null;
  isAssignedFixed: boolean;
  isLoading: boolean;
  setActiveRegisterById: (registerId: number) => void;
  refreshRegisters: () => Promise<void>;
}

const RegisterContext = createContext<RegisterContextType | undefined>(undefined);

const STORAGE_KEY = 'frontstock_active_register_id';

export function RegisterProvider({ children }: { children: React.ReactNode }) {
  const { activeBranch, isLoading: branchLoading } = useBranch();
  const [registers, setRegisters] = useState<Register[]>([]);
  const [activeRegister, setActiveRegister] = useState<Register | null>(null);
  const [isAssignedFixed, setIsAssignedFixed] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  const initRegisters = useCallback(async () => {
    if (!activeBranch) {
      setRegisters([]);
      setActiveRegister(null);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const userId = session?.user?.id;
      const cachedRegisters = userId
        ? await loadOfflineSnapshot<Register[]>(userId, `registers:${activeBranch.id}`)
        : null;
      // 1. Obtener cajas activas
      const result = navigator.onLine
        ? await getActiveRegisters(activeBranch.id)
        : { success: false, data: undefined };
      const activeList = result.success
        ? result.data || []
        : cachedRegisters || [];
      if (result.success && userId) {
        await cacheOfflineSnapshot(userId, `registers:${activeBranch.id}`, activeList);
      }
      setRegisters(activeList);

      if (activeList.length === 0) {
        setIsLoading(false);
        return;
      }

      // 2. Verificar si el usuario autenticado tiene una caja fija asignada en su perfil
      let fixedId: number | null = null;

      if (session?.user?.id && navigator.onLine) {
        const assignment = await getUserAssignedRegister(session.user.id, activeBranch.id);
        if (assignment.success && assignment.data?.id) fixedId = Number(assignment.data.id);
        if (assignment.success) {
          await cacheOfflineSnapshot(session.user.id, `assignedRegister:${activeBranch.id}`, fixedId);
        }
      } else if (session?.user?.id) {
        fixedId = await loadOfflineSnapshot<number | null>(session.user.id, `assignedRegister:${activeBranch.id}`);
      }

      // Si tiene caja fija asignada
      if (fixedId) {
        const match = activeList.find((r) => r.id === fixedId);
        if (match) {
          setActiveRegister(match);
          setIsAssignedFixed(true);
          setIsLoading(false);
          return;
        }
      }

      // 3. Si no tiene caja fija, leer de localStorage o asignar la primera activa
      setIsAssignedFixed(false);
      const storageKey = `${STORAGE_KEY}_${activeBranch.id}`;
      const savedId = typeof window !== 'undefined' ? localStorage.getItem(storageKey) : null;
      const parsedId = savedId ? parseInt(savedId, 10) : null;

      const matched = parsedId ? activeList.find((r) => r.id === parsedId) : null;
      const resolved = matched || activeList[0] || null;

      setActiveRegister(resolved);
      if (resolved && typeof window !== 'undefined') {
        localStorage.setItem(storageKey, String(resolved.id));
      }
    } catch (err) {
      console.error('[RegisterContext] Error initializing registers:', err);
    } finally {
      setIsLoading(false);
    }
  }, [activeBranch]);

  useEffect(() => {
    if (!branchLoading) void initRegisters();
  }, [branchLoading, initRegisters]);

  const setActiveRegisterById = useCallback(
    (registerId: number) => {
      if (isAssignedFixed) {
        toast.error('Tu usuario tiene una caja asignada fija por el administrador.');
        return;
      }

      const match = registers.find((r) => r.id === registerId);
      if (match) {
        setActiveRegister(match);
        if (typeof window !== 'undefined') {
          localStorage.setItem(`${STORAGE_KEY}_${activeBranch?.id ?? 'none'}`, String(match.id));
        }
        toast.success(`Caja activa: ${match.name}`, { id: 'active-register-toast' });
      }
    },
    [registers, isAssignedFixed, activeBranch]
  );

  return (
    <RegisterContext.Provider
      value={{
        registers,
        activeRegister,
        isAssignedFixed,
        isLoading,
        setActiveRegisterById,
        refreshRegisters: initRegisters,
      }}
    >
      {children}
    </RegisterContext.Provider>
  );
}

export function useRegister() {
  const context = useContext(RegisterContext);
  if (!context) {
    throw new Error('useRegister debe utilizarse dentro de un RegisterProvider');
  }
  return context;
}
