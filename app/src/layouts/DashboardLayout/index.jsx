import React, { useEffect, useMemo } from "react";
import { useSelector, useDispatch } from "react-redux";
import { getUserAuthDetails } from "store/slices/global/user/selectors";
import { useLocation } from "react-router-dom";
import {
  isPricingPage,
  isGoodbyePage,
  isInvitePage,
  isSettingsPage,
  isGithubStudentPackPage,
} from "utils/PathUtils.js";
import Footer from "../../components/sections/Footer";
import DashboardContent from "./DashboardContent";
import { Sidebar } from "./Sidebar";
import { removeElement } from "utils/domUtils";
import { isAppOpenedInIframe, isDesktopMode } from "utils/AppUtils";
import { AppNotificationBanner } from "../../componentsV2/AppNotificationBanner";
import { httpsCallable, getFunctions } from "firebase/functions";
import { globalActions } from "store/slices/global/slice";
import Logger from "lib/logger";
import { PlanExpiredBanner } from "componentsV2/banners/PlanExpiredBanner";
import { getShouldShowDesktopConnected, useDesktopAppConnection } from "hooks/useDesktopAppConnection";
import "./DashboardLayout.scss";
import { ConnectedToDesktopView } from "./ConnectedToDesktopView/ConnectedToDesktopView";
import { getUserOS } from "utils/osUtils";
import { isFeatureCompatible } from "utils/CompatibilityUtils";
import FEATURES from "config/constants/sub/features";
import useRootPathRedirector from "hooks/useRootPathRedirector";
import { ViewOnlyModeBanner } from "components/common/ViewOnlyModeBanner/ViewOnlyModeBanner";
import { useCurrentWorkspaceUserRole } from "hooks";
import { TeamRole } from "types";
import { Conditional } from "components/common/Conditional";
import { MenuHeader } from "./MenuHeader/MenuHeader";
import { useInitPopupConfig } from "hooks/useInitPopupConfig";
import { useWorkspaceFetcher } from "features/workspaces/hooks/useWorkspaceFetcher";

const DashboardLayout = () => {
  const dispatch = useDispatch();
  const location = useLocation();
  const { pathname } = location;
  const user = useSelector(getUserAuthDetails);
  const { isDesktopAppConnected } = useDesktopAppConnection();
  const { role } = useCurrentWorkspaceUserRole();
  const isReadRole = role === TeamRole.read;

  useRootPathRedirector();
  useInitPopupConfig();
  useWorkspaceFetcher();

  const isSidebarVisible = useMemo(
    () =>
      !(
        isPricingPage(pathname) ||
        isGoodbyePage(pathname) ||
        isInvitePage(pathname) ||
        isSettingsPage(pathname) ||
        isGithubStudentPackPage(pathname)
      ),
    [pathname]
  );

  const isAppHeaderVisible = useMemo(() => {
    return !(isPricingPage(pathname) || isGoodbyePage(pathname) || isInvitePage(pathname) || isSettingsPage(pathname));
  }, [pathname]);

  const getEnterpriseAdminDetails = useMemo(() => httpsCallable(getFunctions(), "getEnterpriseAdminDetails"), []);
  const shouldShowDesktopAppConnectedScreen = useMemo(() => {
    return getShouldShowDesktopConnected(pathname);
  }, [pathname]);
  useEffect(() => {
    if (!isAppOpenedInIframe()) return;

    removeElement(".app-sidebar");
    removeElement(".app-header");
    removeElement(".app-footer");
  }, []);

  useEffect(() => {
    if (user.loggedIn && !user?.details?.organization) {
      try {
        getEnterpriseAdminDetails().then((response) => {
          if (response.data.success) {
            dispatch(globalActions.updateOrganizationDetails(response.data.enterpriseData));
          }
        });
      } catch (e) {
        Logger.log(e);
      }
    }
  }, [getEnterpriseAdminDetails, user.loggedIn, user?.details?.organization, dispatch]);

  // Skip link (WCAG 2.4.1): first Tab stop; moves focus into <main> without changing the URL.
  const skipToMainContent = (event) => {
    event.preventDefault();
    document.getElementById("main-content")?.focus();
  };

  return (
    <>
      <a className="skip-to-main-content" href="#main-content" onClick={skipToMainContent}>
        Skip to main content
      </a>
      <AppNotificationBanner />
      <PlanExpiredBanner />

      <div className={`app-layout app-dashboard-layout  ${isReadRole ? "read-role" : ""}`}>
        {isAppHeaderVisible && (
          <header
            className={`app-header ${
              isDesktopMode() && isFeatureCompatible(FEATURES.FRAMELESS_DESKTOP_APP)
                ? `app-mode-desktop app-mode-desktop-${getUserOS()}`
                : ""
            }`}
          >
            <MenuHeader />
            <Conditional condition={isReadRole}>
              <ViewOnlyModeBanner />
            </Conditional>
          </header>
        )}

        {isDesktopAppConnected && shouldShowDesktopAppConnectedScreen ? (
          <ConnectedToDesktopView />
        ) : (
          <>
            <div className="app-sidebar">{isSidebarVisible && <Sidebar />}</div>
            <main id="main-content" className="app-main-content" tabIndex={-1}>
              <DashboardContent />
            </main>
            <footer className="app-footer">
              <Footer />
            </footer>
          </>
        )}
      </div>
    </>
  );
};

export default DashboardLayout;
