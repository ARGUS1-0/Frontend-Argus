"use client";

import { Bot } from "lucide-react";

import { CardTitle } from "@/core/layout/PageLayout";

import type { Vulnerability } from "../../domain/vulnerability";
import { aiActionUI } from "../vulnerability-ui";

interface Props {
  items: Vulnerability[];
  onSelect: (id: string) => void;
}

export function AgentAnalysisPanel({ items, onSelect }: Props) {
  const analyzedItems = items.filter((item) => item.aiAnalysis != null);

  return (
    <section className="dashboard-card min-w-0">
      <CardTitle icon={<Bot size={18} />} title="Análisis del agente" />

      {analyzedItems.length === 0 ? (
        <p className="mt-4 text-sm text-muted">
          Aún no hay hallazgos analizados.
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-line">
          {analyzedItems.map((item) => {
            const action = item.aiAnalysis?.action;
            const justification = item.aiAnalysis?.justification?.trim();

            return (
              <li key={item.id} className="py-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-medium">{item.title}</p>
                    <p className="text-xs text-muted">{item.id}</p>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      onSelect(item.id);
                      document.getElementById("mitigacion")?.scrollIntoView({
                        behavior: "smooth",
                        block: "nearest",
                      });
                    }}
                    aria-label={`Ver detalle de ${item.id}`}
                    className="text-sm font-medium text-brand hover:underline"
                  >
                    Ver detalle
                  </button>
                </div>

                <p className="mt-2 text-sm">
                  <strong>Veredicto:</strong>{" "}
                  {action ? aiActionUI[action] : "Sin veredicto"}
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm">
                  <strong>Justificación:</strong>{" "}
                  {justification || "Sin justificación"}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}