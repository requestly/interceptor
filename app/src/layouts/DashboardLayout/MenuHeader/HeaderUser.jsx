import { useEffect, useMemo, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useLocation, useNavigate } from "react-router-dom";
import { Dropdown, Col, Avatar, Spin, Row } from "antd";
import { getAppMode } from "store/selectors";
import { getUserAuthDetails } from "store/slices/global/user/selectors";
import { globalActions } from "store/slices/global/slice";
import {
  redirectToAccountDetails,
  redirectToMyPlan,
  redirectToOAuthUrl,
  redirectToProfileSettings,
  redirectToSettings,
  redirectToWorkspaceSettings,
} from "utils/RedirectionUtils";
import { handleLogoutButtonOnClick } from "features/onboarding/components/auth/components/Form/actions";
import APP_CONSTANTS from "config/constants";
import { SOURCE } from "modules/analytics/events/common/constants";
import { getUserAvatarUrl } from "utils/ImageUtils";
import { trackHeaderClicked } from "modules/analytics/events/common/onboarding/header";
import { trackUpgradeClicked } from "modules/analytics/events/misc/monetizationExperiment";
import { CONSTANTS as GLOBAL_CONSTANTS } from "@requestly/requestly-core";
import { isSafariBrowser } from "actions/ExtensionActions";
import { isActiveWorkspaceShared } from "store/slices/workspaces/selectors";
import { RQButton } from "lib/design-system-v2/components";

import { useIsBrowserStackIntegrationOn } from "hooks/useIsBrowserStackIntegrationOn";
import { trackLoginButtonClicked } from "modules/analytics/events/common/auth/login";
import { trackSignUpButtonClicked } from "modules/analytics/events/common/auth/signup";
import { setRedirectMetadata } from "features/onboarding/utils";
import { LoggedOutPopover } from "./LoggedOutPopover/LoggedOutPopover";

export default function HeaderUser() {
  const navigate = useNavigate();
  const location = useLocation();
  //Global State
  const dispatch = useDispatch();
  const user = useSelector(getUserAuthDetails);
  const isSharedWorkspaceMode = useSelector(isActiveWorkspaceShared);
  const appMode = useSelector(getAppMode);
  const isBrowserstackIntegrationOn = useIsBrowserStackIntegrationOn();

  const userName = user.loggedIn ? user?.details?.profile?.displayName ?? "User" : null;
  const userPhoto =
    user.loggedIn && user?.details?.profile
      ? getUserAvatarUrl(user.details.profile.email, user.details.profile.photoURL)
      : null;
  const userEmail = user?.details?.profile?.email;
  const planDetails = user?.details?.planDetails;

  // Component State
  const [loading, setLoading] = useState(false);
  const [hideUserDropDown, setHideUserDropdown] = useState(false);
  const [isSignupButtonLoading, setIsSignupButtonLoading] = useState(false);
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState(false);

  useEffect(() => {
    const isAuthRoute = Object.values(APP_CONSTANTS.PATHS.AUTH).some(
      (AUTH_PATH) => location.pathname === AUTH_PATH.ABSOLUTE
    );
    setHideUserDropdown(isAuthRoute);
    // Hiding unmounts the Dropdown, which comes back closed; keep aria-expanded in step.
    if (isAuthRoute) setIsProfileMenuOpen(false);
  }, [location]);

  const menuPropItems = useMemo(
    () => [
      {
        icon: <Avatar size={42} src={userPhoto} alt="" shape="square" className="cursor-pointer header-user-avatar" />,
        onClick: () => redirectToAccountDetails(navigate),
        label: (
          <div className="profile-details">
            <div className="profile-username">{userName}</div>
            {userEmail ? <div className="text-gray text-sm">{userEmail}</div> : null}
          </div>
        ),
      },
      { type: "divider" },
      {
        label: "Profile",
        onClick: () => redirectToProfileSettings(navigate, window.location.pathname, "header"),
      },
      {
        label: "Manage team workspaces",
        onClick: () => redirectToWorkspaceSettings(navigate, window.location.pathname, "header"),
      },
      {
        label: "Plans and Billing",
        onClick: () => redirectToMyPlan(navigate, window.location.pathname, "header"),
      },
      {
        label: "Settings",
        onClick: () => redirectToSettings(navigate, window.location.pathname, "header"),
      },
      { type: "divider" },
      {
        label: "Sign out",
        onClick: () => {
          setLoading(true);
          handleLogoutButtonOnClick(appMode, isSharedWorkspaceMode, dispatch)
            .then(() => {
              dispatch(
                globalActions.updateHardRefreshPendingStatus({
                  type: "rules",
                })
              );
            })
            .finally(() => setLoading(false));
        },
      },
    ],
    [appMode, dispatch, isSharedWorkspaceMode, navigate, userEmail, userPhoto, userName]
  );

  const handleAuthButtonClick = (authMode) => {
    dispatch(
      globalActions.toggleActiveModal({
        modalName: "authModal",
        newValue: true,
        newProps: {
          authMode,
          redirectURL: window.location.href,
          eventSource: SOURCE.NAVBAR,
        },
      })
    );
  };

  if (loading) {
    return (
      <span>
        <Spin
          size="small"
          style={{
            marginLeft: 8,
            marginRight: 8,
          }}
        />
      </span>
    );
  }

  const handleSignupClick = () => {
    trackSignUpButtonClicked(SOURCE.NAVBAR);
    if (appMode === GLOBAL_CONSTANTS.APP_MODES.DESKTOP) {
      handleAuthButtonClick(APP_CONSTANTS.AUTH.ACTION_LABELS.SIGN_UP);
      return;
    }

    if (isBrowserstackIntegrationOn) {
      setIsSignupButtonLoading(true);
      setRedirectMetadata({ source: SOURCE.NAVBAR, redirectURL: window.location.href });
      redirectToOAuthUrl(navigate);
      return;
    } else {
      handleAuthButtonClick(APP_CONSTANTS.AUTH.ACTION_LABELS.SIGN_UP);
    }
  };

  return hideUserDropDown ? null : (
    <section>
      {user.loggedIn && user?.details?.profile ? (
        <Row align="middle" gutter={4} wrap={false}>
          <Col>
            <Dropdown
              trigger={["click"]}
              overlayClassName="header-profile-dropdown"
              // antd 4 closes the menu on item click without calling onOpenChange, so reset the state here too.
              menu={{ items: menuPropItems, onClick: () => setIsProfileMenuOpen(false) }}
              placement="bottomLeft"
              className="header-profile-dropdown-trigger no-drag"
              onOpenChange={(open) => {
                setIsProfileMenuOpen(open);
                open && trackHeaderClicked("user_menu");
              }}
            >
              {/* A native button makes the menu reachable and operable by keyboard; it carries the name. */}
              <button
                type="button"
                className="header-profile-trigger-btn"
                aria-label="Account menu"
                aria-haspopup="menu"
                aria-expanded={isProfileMenuOpen}
              >
                <Avatar
                  size={28}
                  src={userPhoto}
                  alt=""
                  shape="square"
                  className="cursor-pointer"
                  style={{ marginTop: 2 }}
                />
              </button>
            </Dropdown>
          </Col>
          <Col>
            {!isSafariBrowser() && (!planDetails?.planId || !["active", "past_due"].includes(planDetails?.status)) ? (
              <RQButton
                type="primary"
                className="header-upgrade-btn"
                onClick={() => {
                  trackUpgradeClicked("header");
                  dispatch(
                    globalActions.toggleActiveModal({
                      modalName: "pricingModal",
                      newValue: true,
                      newProps: { selectedPlan: null, source: "header_upgrade_button" },
                    })
                  );
                }}
              >
                Upgrade
              </RQButton>
            ) : null}
          </Col>
        </Row>
      ) : appMode === GLOBAL_CONSTANTS.APP_MODES.DESKTOP ? (
        <LoggedOutPopover />
      ) : (
        <div className="auth-button-group">
          <RQButton
            className="layout-header-signup-btn no-drag"
            onClick={() => {
              trackLoginButtonClicked(SOURCE.NAVBAR);
              handleAuthButtonClick(APP_CONSTANTS.AUTH.ACTION_LABELS.LOG_IN);
            }}
          >
            Sign in
          </RQButton>
          <RQButton
            loading={isSignupButtonLoading}
            type="primary"
            className="layout-header-signup-btn no-drag"
            onClick={handleSignupClick}
          >
            Sign up
          </RQButton>
        </div>
      )}
    </section>
  );
}
