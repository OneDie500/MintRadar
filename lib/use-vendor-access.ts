
"use client";

import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import {
  getVendorMemberships,
  type ActiveVendorMembership,
} from "./active-vendor";

type VendorAccessState = {
  loading: boolean;
  isAuthenticated: boolean;
  isVendor: boolean;
  memberships: ActiveVendorMembership[];
  error: string | null;
};

function initialState(): VendorAccessState {
  return {
    loading: true,
    isAuthenticated: false,
    isVendor: false,
    memberships: [],
    error: null,
  };
}

export function useVendorAccess() {
  const [state, setState] =
    useState<VendorAccessState>(initialState);

  useEffect(() => {
    let mounted = true;
    let requestVersion = 0;
    let pendingTimer: ReturnType<typeof setTimeout> | null =
      null;

    function isCurrent(version: number): boolean {
      return mounted && version === requestVersion;
    }

    async function verifyAccess(version: number) {
      let authenticated = false;

      try {
        const {
          data: { user },
          error: userError,
        } = await supabase.auth.getUser();

        if (!isCurrent(version)) return;

        if (userError || !user) {
          setState({
            ...initialState(),
            loading: false,
          });

          return;
        }

        authenticated = true;

        const memberships = await getVendorMemberships(
          supabase,
          user.id
        );

        if (!isCurrent(version)) return;

        const validMemberships = memberships.filter(
          (membership) =>
            Boolean(
              membership.vendor &&
                membership.vendor.id === membership.vendor_id
            )
        );

        setState({
          loading: false,
          isAuthenticated: true,
          isVendor: validMemberships.length > 0,
          memberships: validMemberships,
          error: null,
        });
      } catch (error) {
        if (!isCurrent(version)) return;

        console.error(
          "MintRadar vendor access verification failed:",
          error
        );

        setState({
          loading: false,
          isAuthenticated: authenticated,
          isVendor: false,
          memberships: [],
          error: "Unable to verify vendor access.",
        });
      }
    }

    function scheduleVerification() {
      const version = ++requestVersion;

      if (pendingTimer !== null) {
        clearTimeout(pendingTimer);
      }

      if (mounted) {
        setState(initialState());
      }

      pendingTimer = setTimeout(() => {
        pendingTimer = null;

        if (isCurrent(version)) {
          void verifyAccess(version);
        }
      }, 0);
    }

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (!mounted) return;

      if (event === "SIGNED_OUT") {
        requestVersion++;

        if (pendingTimer !== null) {
          clearTimeout(pendingTimer);
          pendingTimer = null;
        }

        setState({
          ...initialState(),
          loading: false,
        });

        return;
      }

      scheduleVerification();
    });

    function handleFocus() {
      scheduleVerification();
    }

    window.addEventListener("focus", handleFocus);

    scheduleVerification();

    return () => {
      mounted = false;
      requestVersion++;

      if (pendingTimer !== null) {
        clearTimeout(pendingTimer);
      }

      subscription.unsubscribe();

      window.removeEventListener("focus", handleFocus);
    };
  }, []);

  return {
    ...state,
    canUseBuyingCalculator:
      !state.loading &&
      state.isAuthenticated &&
      state.isVendor &&
      !state.error,
  };
}
