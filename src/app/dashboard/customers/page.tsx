import { redirect } from "next/navigation";
import type { CustomerListFilters } from "@/lib/customer-mail/types";
import CustomerWorkspace from "./CustomerWorkspace";

export default async function Customers({ searchParams }: { searchParams: Promise<CustomerListFilters> }) {
  const filters = await searchParams;
  if (!Object.values(filters).some(Boolean)) redirect("/dashboard");
  return <CustomerWorkspace searchParams={searchParams} />;
}
