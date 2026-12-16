import { useMemo } from "react";
import { useSelector } from "react-redux";
import { Header } from "antd/lib/layout/layout";
import WorkspaceSelector from "./WorkspaceSelector/WorkspaceSelector";
import DesktopAppProxyInfo from "components/sections/Navbars/NavbarRightContent/DesktopAppProxyInfo";
import { trackHeaderClicked, trackTopbarClicked } from "modules/analytics/events/common/onboarding/header";
import LINKS from "config/constants/sub/links";
import { RQButton } from "lib/design-system-v2/components";
import Settings from "assets/icons/settings.svg?react";
import HeaderUser from "./HeaderUser";
import { redirectToSettings } from "utils/RedirectionUtils";
import { useNavigate } from "react-router-dom";
import { isSafariBrowser } from "actions/ExtensionActions";
import { getAppMode } from "store/selectors";
import { CONSTANTS as GLOBAL_CONSTANTS } from "@requestly/requestly-core";
import { Col } from "antd";
import PremiumPlanBadge from "./PremiumPlanBadge/PremiumPlanBadge";
import DevScriptModeBadge from "./DevScriptModeBadge";
import { getUserAuthDetails } from "store/slices/global/user/selectors";
import GitHubButton from "react-github-btn";
import "./menuHeader.scss";

export const MenuHeader = () => {
  const navigate = useNavigate();
  const appMode = useSelector(getAppMode);
  const user = useSelector(getUserAuthDetails);

  const gitHubStarButton = useMemo(() => {
    return (
      <span className="github-star-button" onClick={() => trackHeaderClicked("github_star_button")}>
        <GitHubButton
          href="https://github.com/requestly/interceptor"
          data-color-scheme="dark_dimmed"
          data-text="Star"
          data-show-count="true"
          aria-label="Star Requestly on GitHub"
          title="Star Requestly on GitHub"
        />
      </span>
    );
  }, []);

  // role: inside antd's <section>, a bare <header> is not a banner landmark (WCAG 1.3.1).
  return (
    <Header className="app-primary-header" role="banner">
      <div className="app-primary-header-section app-primary-header__left">
        <WorkspaceSelector />
        <a
          target="_blank"
          rel="noreferrer"
          href={LINKS.YOUTUBE_TUTORIALS}
          onClick={() => trackTopbarClicked("tutorials")}
          className="no-drag app-primary-header-link"
        >
          Tutorials
        </a>
      </div>
      <div className="app-primary-header-section app-primary-header__mid no-drag">
        <DesktopAppProxyInfo />
      </div>
      <div className="app-primary-header-section app-primary-header__right no-drag">
        <div className="header-gap-wide">
          <DevScriptModeBadge />
          {!isSafariBrowser() &&
            (appMode === GLOBAL_CONSTANTS.APP_MODES.DESKTOP ||
              (appMode !== GLOBAL_CONSTANTS.APP_MODES.DESKTOP &&
                user?.details?.planDetails?.status !== "canceled")) && (
              <Col className="no-drag">
                <PremiumPlanBadge />
              </Col>
            )}

          {/* TEMPORARY DISABLED */}
          {/* <RQButton
            size="small"
            className="header-search-btn no-drag"
            onClick={() => dispatch(globalActions.updateIsCommandBarOpen(true))}
          >
            <div className="header-search-btn-content">
              <SearchOutlined /> Search
            </div>
            <div className="search-shortcut-annotation">⌘+K</div>
          </RQButton> */}
        </div>
        <div className="app-primary-header__right-section">
          <div>{gitHubStarButton}</div>
        </div>

        <div className="app-primary-header__right-section">
          <RQButton
            type="transparent"
            aria-label="Settings"
            icon={<Settings />}
            onClick={() => redirectToSettings(navigate, window.location.pathname, "header")}
          />
          <HeaderUser />
        </div>
      </div>
    </Header>
  );
};
