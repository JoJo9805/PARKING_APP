import { useCallback, useEffect, useState } from "react";
import { ref, getDownloadURL } from "firebase/storage";
import { parkingApi, apiJson } from "../api/parkingApi";
import { storage } from "../firebase";
import {
  Lot,
  Slot,
  GateEvent,
  Session,
  Reservation,
  Transaction,
  UserAccount,
  Device,
  DeviceCommand,
} from "../types";

function useApiPoll<T>(label: string, fetchData: () => Promise<T>) {
  const [data, setData] = useState<T>();
  const [loading, setLoading] = useState(true);

  const refetch = useCallback(async () => {
    try {
      const next = await fetchData();
      setData(next);
    } catch (error) {
      console.error(`Unable to load ${label} from parking API:`, error);
    } finally {
      setLoading(false);
    }
  }, [fetchData, label]);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const next = await fetchData();
        if (active) setData(next);
      } catch (error) {
        console.error(`Unable to load ${label} from parking API:`, error);
      } finally {
        if (active) {
          setLoading(false);
          timer = setTimeout(() => void refresh(), 5_000);
        }
      }
    };
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [fetchData, label]);

  return { data, loading, refetch };
}

function items<T>(response: { items?: T[] }): T[] {
  return response.items || [];
}

export function useLot(lotId = "lot_live_01") {
  const fetchLot = useCallback(
    async () => parkingApi<Lot>(`/api/v1/lots/${encodeURIComponent(lotId)}`),
    [lotId]
  );
  const { data: lot = null, loading, refetch } = useApiPoll<Lot | null>("lot", fetchLot);

  const updateConfig = async (newConfig: Partial<Lot>) => {
    await parkingApi(
      `/api/v1/admin/lots/${encodeURIComponent(lotId)}`,
      apiJson("PUT", newConfig)
    );
  };

  return { lot, loading, updateConfig, refetch };
}

export function useSlots(lotId = "lot_live_01") {
  const fetchSlots = useCallback(
    async () => items(await parkingApi<{ items: Slot[] }>(
      `/api/v1/lots/${encodeURIComponent(lotId)}/slots`
    )),
    [lotId]
  );
  const { data: slots = [], loading, refetch } = useApiPoll("slots", fetchSlots);
  return { slots, loading, refetch };
}

export function useGateEvents(lotId = "lot_live_01", max = 50) {
  const fetchEvents = useCallback(async () => {
    const query = new URLSearchParams({ lotId, limit: String(max) });
    return items(await parkingApi<{ items: GateEvent[] }>(
      `/api/v1/admin/gate-events?${query}`
    ));
  }, [lotId, max]);
  const { data: events = [], loading, refetch } = useApiPoll("gate events", fetchEvents);
  return { events, loading, refetch };
}

export function useSessions(max = 50) {
  const fetchSessions = useCallback(async () =>
    items(await parkingApi<{ items: Session[] }>("/api/v1/admin/sessions"))
      .slice(0, max), [max]);
  const { data: sessions = [], loading, refetch } = useApiPoll("sessions", fetchSessions);
  return { sessions, loading, refetch };
}

export function useReservations(max = 50) {
  const fetchReservations = useCallback(async () =>
    items(await parkingApi<{ items: Reservation[] }>("/api/v1/admin/reservations"))
      .slice(0, max), [max]);
  const { data: reservations = [], loading, refetch } =
    useApiPoll("reservations", fetchReservations);
  return { reservations, loading, refetch };
}

export function useUsers(max = 50) {
  const fetchUsers = useCallback(async () =>
    items(await parkingApi<{ items: UserAccount[] }>("/api/v1/admin/users"))
      .slice(0, max), [max]);
  const { data: users = [], loading, refetch } = useApiPoll("users", fetchUsers);
  return { users, loading, refetch };
}

export function useDevices() {
  const fetchDevices = useCallback(async () =>
    items(await parkingApi<{ items: Device[] }>("/api/v1/admin/devices")), []);
  const { data: devices = [], loading, refetch } = useApiPoll("devices", fetchDevices);
  return { devices, loading, refetch };
}

export function useDeviceCommands(max = 20) {
  const fetchCommands = useCallback(async () => {
    const query = new URLSearchParams({ limit: String(max) });
    return items(await parkingApi<{ items: DeviceCommand[] }>(
      `/api/v1/admin/device-commands?${query}`
    ));
  }, [max]);
  const { data: commands = [], loading, refetch } =
    useApiPoll("device commands", fetchCommands);
  return { commands, loading, refetch };
}

export function useTransactions(max = 100) {
  const fetchTransactions = useCallback(async () =>
    items(await parkingApi<{ items: Transaction[] }>("/api/v1/admin/transactions"))
      .slice(0, max), [max]);
  const { data: transactions = [], loading } =
    useApiPoll("transactions", fetchTransactions);
  return { transactions, loading };
}

export function useStorageUrl(imagePathOrUrl?: string) {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!imagePathOrUrl) {
      setUrl(null);
      setLoading(false);
      return;
    }
    if (/^(https?:|data:)/i.test(imagePathOrUrl)) {
      setUrl(imagePathOrUrl);
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    getDownloadURL(ref(storage, imagePathOrUrl))
      .then(downloadUrl => {
        if (active) setUrl(downloadUrl);
      })
      .catch(error => {
        console.warn(`Unable to load Firebase Storage URL (${imagePathOrUrl}):`, error);
        if (active) setUrl(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [imagePathOrUrl]);

  return { url, loading };
}
