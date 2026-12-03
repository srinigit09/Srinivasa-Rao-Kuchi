import React, { createContext, useContext, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from './AuthContext';
import { BuildingType } from '../types';

interface BuildingOption {
  id: string;
  name: string;
  building_type: BuildingType;
}

interface SelectedBuildingContextType {
  selectedBuildingId: string;
  setSelectedBuildingId: (id: string) => void;
  /** The owner's properties, loaded once at start-up so every property dropdown is filled the moment a page opens. */
  buildings: BuildingOption[];
  setBuildings: (list: BuildingOption[]) => void;
}

const SelectedBuildingContext = createContext<SelectedBuildingContextType>({
  selectedBuildingId: '',
  setSelectedBuildingId: () => {},
  buildings: [],
  setBuildings: () => {},
});

export const SelectedBuildingProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { ownerId, session } = useAuth();
  const [selectedBuildingId, setSelectedBuildingId] = useState<string>('');
  const [buildings, setBuildings] = useState<BuildingOption[]>([]);

  // Load the property list as soon as we know whose data to show; clear it on sign-out.
  useEffect(() => {
    if (!session || !ownerId) { setBuildings([]); setSelectedBuildingId(''); return; }
    let cancelled = false;
    supabase.from('buildings').select('id, name, building_type').eq('owner_id', ownerId).order('name')
      .then(({ data }) => {
        if (cancelled || !data) return;
        setBuildings(data as BuildingOption[]);
        // Nothing chosen yet: start on the first property so the Home page can show it straight away
        setSelectedBuildingId(cur => cur || (data[0]?.id ?? ''));
      });
    return () => { cancelled = true; };
  }, [ownerId, !!session]);

  return (
    <SelectedBuildingContext.Provider value={{ selectedBuildingId, setSelectedBuildingId, buildings, setBuildings }}>
      {children}
    </SelectedBuildingContext.Provider>
  );
};

export const useSelectedBuilding = () => useContext(SelectedBuildingContext);
