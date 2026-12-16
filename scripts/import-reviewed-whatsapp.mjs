// Import an operator-reviewed private plan into the local CRM, atomically and once per inquiry.
import dotenv from "dotenv";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { pathToFileURL } from "node:url";
import { maintenanceGate } from "./operation-policy.mjs";

const entry = z.object({
  key: z.string().regex(/^WA-[a-f0-9]{28}$/), title: z.string().min(1).max(255),
  contact: z.string().min(1).max(128), company: z.string().max(255), country: z.string().max(64),
  phones: z.array(z.string().regex(/^\+[1-9]\d{6,14}$/)), email: z.union([z.literal(""), z.email()]),
  otherContacts: z.array(z.object({name:z.string().min(1).max(128), phone:z.string().optional(), email:z.email().optional()})).default([]),
  customer: z.number().int().positive().nullable(), first: z.iso.datetime(), last: z.iso.datetime(),
  review: z.unknown(),
});

export async function importWhatsApp(actor, rows, apply) {
  const { prisma } = await import("../src/lib/prisma.ts");
  const { whatsAppReview } = await import("../src/lib/customer-mail/whatsapp.ts");
  const entries = z.array(entry).min(1).parse(rows);
  if (new Set(entries.map(r => r.key)).size !== entries.length) throw Error("Duplicate inquiry keys");
  const saved = [];
  const dryRun = new Error("Dry run");
  try {
    await prisma.$transaction(async tx => {
      await tx.user.findFirstOrThrow({ where: {id: actor, teamRole: {in:["owner","admin"]}, deletedAt:null, status:1} });
      for (const row of entries) {
        const review = whatsAppReview.parse(row.review);
        if (row.last < row.first) throw Error("Invalid communication dates");
        const exists = await tx.lead.findUnique({where:{leadNo:row.key}});
        if (exists) {
          if (exists.userId!==actor || exists.sourceType!=="whatsapp" || !exists.customerId || exists.deletedAt || exists.remark !== JSON.stringify(review)) throw Error("Conflicting prior import");
          saved.push(String(exists.customerId));
          continue;
        }
        const identities = [
          ...(row.email ? [{email:row.email}] : []),
          ...row.phones.flatMap(phone => [{phone},{whatsapp:phone}]),
        ];
        const seen = new Set();
        if (identities.length) {
          for (const c of await tx.customer.findMany({where:{deletedAt:null,OR:identities},select:{id:true}})) seen.add(String(c.id));
          for (const c of await tx.customerContact.findMany({where:{deletedAt:null,OR:identities},select:{customerId:true}})) seen.add(String(c.customerId));
        }
        if (seen.size && (!row.customer || seen.size!==1 || !seen.has(String(row.customer)))) throw Error("Identity changed: " + row.key);
        let customerId;
        const firstChannel = review.firstOther && review.firstOther.at < row.first ? review.firstOther.kind : "WhatsApp";
        if (row.customer) {
          if (!seen.size) throw Error("Missing confirmed contact identity");
          customerId = (await tx.customer.findFirstOrThrow({where:{id:BigInt(row.customer),deletedAt:null}})).id;
        } else {
          const c = await tx.customer.create({ data: {
            userId:actor,ownerId:actor,customerName:row.company || row.contact,companyName:row.company || null,
            contactName:row.contact,email:row.email || null,whatsapp:row.phones[0] || null,country:row.country || null,
            sourceChannel:firstChannel,customerSource:firstChannel,interestedProduct:review.need.slice(0,255),
            nextAction:review.next.slice(0,255),lastActivityAt:new Date(row.last),activitySummary:"WhatsApp 客户沟通",
          } });
          customerId=c.id;
          await tx.customerContact.create({data:{customerId,userId:actor,name:row.contact,email:row.email || null,whatsapp:row.phones[0] || null,isPrimary:1}});
        }
        for (const extra of row.otherContacts) {
          await tx.customerContact.create({data:{userId:actor,customerId,name:extra.name,whatsapp:extra.phone,email:extra.email}});
        }
        if (row.customer && row.phones[0]) {
          await tx.customer.updateMany({where:{id:customerId,OR:[{whatsapp:null},{whatsapp:""}]},data:{whatsapp:row.phones[0]}});
        }
        const lead = await tx.lead.create({data:{
          leadNo:row.key,sourceType:"whatsapp",userId:actor,customerId,title:row.title,
          createdAt:new Date(row.first),contactName:row.contact,companyName:row.company || null,email:row.email || null,
          phone:row.phones[0] || null,country:row.country || null,interestedProduct:review.need.slice(0,255),
          remark:JSON.stringify(review),status:review.historical ? "closed" : "open",
        }});
        await tx.customerActivity.create({data:{userId:actor,customerId,activityType:"whatsapp",relatedType:"whatsapp",relatedId:lead.id,
          title:"WhatsApp · "+row.title,content:review.need+"\n"+review.next,occurredAt:new Date(row.last)}});
        saved.push(String(customerId));
      }
      if (!apply) throw dryRun;
    }, {isolationLevel:"Serializable",timeout:60000});
  } catch (error) { if (error !== dryRun) throw error; }
  return saved;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  dotenv.config({path:[".env.local",".env"],quiet:true});
  const [actor, input, mode, ...extra] = process.argv.slice(2);
  if (!["localhost","127.0.0.1","[::1]"].includes(new URL(process.env.DATABASE_URL).hostname) ||
      !/^[1-9]\d*$/.test(actor) || !input || !["--apply","--check"].includes(mode) || extra.length) throw Error("Expected local database, operator ID, private plan and --check or --apply");
  const { prisma } = await import("../src/lib/prisma.ts");
  const release = mode === "--apply" ? await maintenanceGate("import-whatsapp", { inputs: [input], details: { actor } }) : () => {};
  try {
    if (!release) process.exitCode = 0;
    else {
    const ids = await importWhatsApp(BigInt(actor), JSON.parse(await readFile(input,"utf8")), mode==="--apply");
    console.log(JSON.stringify({mode,records:ids.length,profiles:new Set(ids).size}));
    }
  } finally {
    release?.();
    await prisma.$disconnect();
  }
}
