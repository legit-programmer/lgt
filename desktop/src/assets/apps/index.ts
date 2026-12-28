import gmail from "./gmail.svg";
import googleDrive from "./google-drive.svg";
import oneDrive from "./onedrive.svg";
import outlook from "./outlook.svg";

/** By service id. Bundled, so no screen asks another site for them. Sources: README.md. */
export const APP_LOGOS: Record<string, string> = { gmail, googledrive: googleDrive, outlook, one_drive: oneDrive };
