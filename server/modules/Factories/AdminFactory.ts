import { AdminService } from "../Services/AdminService.js";

export function getAdminService(): AdminService {
  return new AdminService();
}
